import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { sql } from "drizzle-orm";
import { asRole, createTestDb, resetRole } from "@opentab/db/test-utils";
import {
  contacts,
  documentAttachments,
  documentFlags,
  documents,
  files,
} from "@opentab/db/schema";
import { seedSaleDocument } from "./helpers/sale-document-fixtures";
import {
  attachToInvoice,
  seedInvoice,
  seedOrgWithUser,
} from "./helpers/accountant-package-fixture";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import { collectPackageDocuments } from "@/lib/accountant-package/collect-documents";
import { getMonthChecklist } from "@/lib/accountant-package/checklist";
import { countOpenFlagsInPeriod } from "@/lib/capabilities/areas/insights/count-open-flags";
import type { ExceptionRow } from "@/lib/documents";

const PERIOD = "2026-03";
const SALES = ["invoice", "credit_note"] as const;
type Db = Awaited<ReturnType<typeof createTestDb>>["db"];

let teardown: () => Promise<void>;
let db: Db;
let a: Awaited<ReturnType<typeof seedOrgWithUser>>;
let b: Awaited<ReturnType<typeof seedOrgWithUser>>;
let n = 0;

/** A stored file of the org, attached to the document. */
async function attach(
  orgId: string,
  documentId: string,
  key = `k${++n}.pdf`,
  provenance: "manual" | "original" | "fetched" = "manual",
) {
  const [file] = await db
    .insert(files)
    .values({
      orgId,
      storageKey: `${orgId}/sales/${key}`,
      sha256: String(++n).padStart(64, "0"),
      mimeType: "application/pdf",
      size: 10,
      originalName: `${key}`,
    })
    .returning();
  await db
    .insert(documentAttachments)
    .values({ orgId, documentId, fileId: file.id, provenance });
  return file;
}

beforeAll(async () => {
  const ctx = await createTestDb();
  db = ctx.db;
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});

describe.each(["owner", "app"] as const)("sale readers as %s", (who) => {
  // Two organisations per role. Seeds run as the owner; the reads run as the
  // role under test, scoped to org A.
  beforeAll(async () => {
    a = await seedOrgWithUser(db, `sr-a-${who}`);
    b = await seedOrgWithUser(db, `sr-b-${who}`);
  });
  beforeEach(async () => {
    if (who === "app") {
      await asRole(db, "opentab_app");
      await db.execute(sql`select set_config('app.org_id', ${a.orgId}, false)`);
    }
  });
  afterEach(async () => {
    await resetRole(db);
  });
  const seed = async <T>(fn: () => Promise<T>) => {
    await resetRole(db);
    try {
      return await fn();
    } finally {
      if (who === "app") await asRole(db, "opentab_app");
    }
  };
  const collect = (kinds: readonly ("invoice" | "credit_note" | "bill")[]) =>
    collectPackageDocuments(a.orgId, PERIOD, db, kinds);
  const entryOf = async (id: string, kinds = SALES) =>
    (await collect(kinds)).find((e) => e.documentId === id);
  const entriesOf = async (id: string) =>
    (await collect(SALES)).filter((e) => e.documentId === id);

  it("lists an issued invoice with its stored date, frozen name and number", async () => {
    const id = await seed(() =>
      seedSaleDocument(db, a.orgId, {
        number: "Ω 0007",
        counterpartyName: "Ελληνικά Έργα Α.Ε.",
        issueDate: "2026-03-31",
      }),
    );
    expect(await entryOf(id)).toEqual({
      section: "issued",
      documentType: "invoice",
      documentId: id,
      date: "2026-03-31",
      counterparty: "Ελληνικά Έργα Α.Ε.",
      number: "Ω 0007",
      source: { kind: "invoice-render", id },
    });
  });

  it("keeps the frozen name when the contact is renamed later", async () => {
    const id = await seed(async () => {
      const id = await seedSaleDocument(db, a.orgId, {
        counterpartyName: "Frozen Name",
        number: "FR 1",
      });
      await db
        .update(contacts)
        .set({ displayName: "Renamed" })
        .where(sql`org_id = ${a.orgId}`);
      return id;
    });
    expect((await entryOf(id))?.counterparty).toBe("Frozen Name");
  });

  it("keeps our own PDF of an invoice when a file was added by hand", async () => {
    const id = await seed(async () => {
      const id = await seedSaleDocument(db, a.orgId, { number: "F 1" });
      await attach(a.orgId, id, "contract.pdf");
      return id;
    });
    expect((await entriesOf(id)).map((e) => e.source)).toEqual([
      { kind: "invoice-render", id },
      expect.objectContaining({ kind: "stored", fileName: "contract.pdf" }),
    ]);
  });

  it("lets an original or fetched file win over our own PDF", async () => {
    const id = await seed(async () => {
      const id = await seedSaleDocument(db, a.orgId, { number: "F 3" });
      await attach(a.orgId, id, "orig.pdf", "original");
      await attach(a.orgId, id, "hand.pdf");
      return id;
    });
    expect((await entriesOf(id)).map((e) => e.source)).toEqual([
      expect.objectContaining({ kind: "stored", fileName: "orig.pdf" }),
      expect.objectContaining({ kind: "stored", fileName: "hand.pdf" }),
    ]);
  });

  it("uses the attached file of an external sale", async () => {
    const ext = await seed(async () => {
      const ext = await seedSaleDocument(db, a.orgId, {
        number: "F 2",
        issuer: "external",
        origin: "integration",
        integration: "mydata",
      });
      await attach(a.orgId, ext, "ext.pdf", "fetched");
      return ext;
    });
    expect((await entryOf(ext))?.source).toMatchObject({ kind: "stored" });
  });

  it("lists a kind without a package name, never leaves it out", async () => {
    const id = await seed(() =>
      seedSaleDocument(db, a.orgId, { kind: "debit_note", number: "DN 1" }),
    );
    const found = (
      await collectPackageDocuments(a.orgId, PERIOD, db, ["debit_note"])
    ).filter((e) => e.documentId === id);
    expect(found.map((e) => e.source)).toEqual([{ kind: "unavailable" }]);
  });

  it("lists an external document without a file as unavailable, never leaves it out", async () => {
    const id = await seed(() =>
      seedSaleDocument(db, a.orgId, {
        number: "X 1",
        issuer: "external",
        origin: "integration",
        integration: "mydata",
      }),
    );
    expect((await entryOf(id))?.source).toEqual({ kind: "unavailable" });
  });

  it("lists an imported external document without a file as unavailable too", async () => {
    const id = await seed(() =>
      seedSaleDocument(db, a.orgId, {
        number: "X 2",
        issuer: "external",
        origin: "import",
      }),
    );
    expect((await entryOf(id))?.source).toEqual({ kind: "unavailable" });
  });

  it("lists an issued credit note, rendered by us", async () => {
    const id = await seed(() =>
      seedSaleDocument(db, a.orgId, { kind: "credit_note", number: "CN 1" }),
    );
    expect(await entryOf(id)).toMatchObject({
      documentType: "credit-note",
      source: { kind: "credit-note-render", id },
    });
  });

  it("leaves out drafts, void and deleted documents, and other months", async () => {
    const ids = await seed(async () => [
      await seedSaleDocument(db, a.orgId, { status: "draft", number: null }),
      await seedSaleDocument(db, a.orgId, {
        status: "void",
        number: "V 1",
        voidedAt: new Date(),
      }),
      await seedSaleDocument(db, a.orgId, {
        status: "draft",
        number: null,
        deletedAt: new Date(),
      }),
      await seedSaleDocument(db, a.orgId, {
        number: "M 1",
        issueDate: "2026-04-01",
      }),
      await seedSaleDocument(db, a.orgId, {
        number: "M 2",
        issueDate: "2026-02-28",
      }),
    ]);
    const listed = new Set((await collect(SALES)).map((e) => e.documentId));
    expect(ids.filter((id) => listed.has(id))).toEqual([]);
  });

  it("lists nothing of another organisation", async () => {
    const other = await seed(() =>
      seedSaleDocument(db, b.orgId, { number: "B 1" }),
    );
    await seed(() => attach(b.orgId, other, "b.pdf"));
    expect(
      (await collect(SALES)).filter((e) => e.documentId === other),
    ).toEqual([]);
  });

  it("reads every page: 101 issued documents give 101 entries", async () => {
    await seed(async () => {
      await db.insert(documents).values(
        Array.from({ length: 101 }, (_, i) => ({
          orgId: a.orgId,
          kind: "invoice",
          direction: "sale",
          typeCode: "380",
          origin: "manual",
          issuer: "opentab",
          status: "issued",
          number: `BULK ${i}`,
          contactId: a.contactId,
          counterpartyName: "Bulk",
          issueDate: "2026-03-15",
          currencyCode: "EUR",
          exchangeRate: "1",
          amountsMode: "recorded",
        })),
      );
    });
    const bulk = (await collect(["invoice"])).filter(
      (e) => e.counterparty === "Bulk",
    );
    expect(bulk).toHaveLength(101);
  });

  it("reads old or new by the kinds: a sale is listed once, from one place", async () => {
    const [oldId, newId] = await seed(async () => [
      (await seedInvoice(db, a, { invoiceNumber: "OLD 1" })).id,
      await seedSaleDocument(db, a.orgId, { number: "NEW 1" }),
    ]);
    const ids = async (kinds: readonly ("invoice" | "credit_note")[]) =>
      (await collect(kinds))
        .filter((e) => e.documentId === oldId || e.documentId === newId)
        .map((e) => e.documentId);
    expect(await ids([])).toEqual([oldId]);
    expect(await ids(["invoice"])).toEqual([newId]);
  });

  it("lists a booked bill as received, missing without a file", async () => {
    const id = await seed(async () => {
      const [bill] = await db
        .insert(documents)
        .values({
          orgId: a.orgId,
          kind: "bill",
          direction: "purchase",
          typeCode: "380",
          origin: "manual",
          issuer: "external",
          status: "booked",
          number: "S 9",
          counterpartyName: "Supplier",
          issueDate: "2026-03-09",
          currencyCode: "EUR",
          exchangeRate: "1",
          amountsMode: "recorded",
          dueDate: "2026-04-09",
        })
        .returning();
      return bill.id;
    });
    expect(await entryOf(id, ["bill"] as never)).toMatchObject({
      section: "received",
      documentType: "expense",
      source: { kind: "missing" },
    });
  });

  describe("flags on a document", () => {
    const flagRow = (over: Partial<ExceptionRow>): ExceptionRow => ({
      kind: "open_flag",
      expenseId: null,
      relatedExpenseId: null,
      invoiceId: null,
      creditNoteId: null,
      inboundDocumentId: null,
      flagId: "f",
      flagKind: "number_conflict",
      flagDetail: null,
      date: null,
      ...over,
    });
    const count = (rows: ExceptionRow[], kinds: readonly "invoice"[]) =>
      countOpenFlagsInPeriod(
        db,
        a.orgId,
        rows,
        { from: "2026-03-01", to: "2026-03-31" },
        kinds,
      );

    it("counts a flag on a document dated in the period, by the slot of its kind", async () => {
      const [inv, note] = await seed(async () => [
        await seedSaleDocument(db, a.orgId, { number: "FL 1" }),
        await seedSaleDocument(db, a.orgId, {
          kind: "credit_note",
          number: "FL 2",
        }),
      ]);
      const rows = [
        flagRow({ flagId: "f1", invoiceId: inv }),
        flagRow({ flagId: "f2", creditNoteId: note }),
      ];
      expect(await count(rows, [])).toBe(0);
      expect(await count(rows, ["invoice"])).toBe(1);
      expect(
        await countOpenFlagsInPeriod(
          db,
          a.orgId,
          rows,
          { from: "2026-03-01", to: "2026-03-31" },
          SALES,
        ),
      ).toBe(2);
    });

    it("does not count a document of another month, a deleted one or one of another organisation", async () => {
      const ids = await seed(async () => [
        await seedSaleDocument(db, a.orgId, {
          number: "FL 3",
          issueDate: "2026-04-02",
        }),
        await seedSaleDocument(db, a.orgId, {
          status: "draft",
          number: null,
          deletedAt: new Date(),
        }),
        await seedSaleDocument(db, b.orgId, { number: "FL 5" }),
      ]);
      const rows = ids.map((id, i) =>
        flagRow({ flagId: `g${i}`, invoiceId: id }),
      );
      expect(
        await countOpenFlagsInPeriod(
          db,
          a.orgId,
          rows,
          { from: "2026-03-01", to: "2026-03-31" },
          SALES,
        ),
      ).toBe(0);
    });

    it("keeps a flag on a document in the checklist of its month", async () => {
      const inv = await seed(async () => {
        const id = await seedSaleDocument(db, a.orgId, { number: "FL 6" });
        await db.insert(documentFlags).values({
          orgId: a.orgId,
          kind: "number_conflict",
          documentId: id,
          detailJson: { reason: "same_number" },
        });
        return id;
      });
      const list = await getMonthChecklist(a.orgId, PERIOD, db, SALES);
      expect(
        list.exceptions.filter(
          (e) => e.kind === "open_flag" && e.invoiceId === inv,
        ),
      ).toHaveLength(1);
      const off = await getMonthChecklist(a.orgId, PERIOD, db, []);
      expect(off.exceptions.filter((e) => e.invoiceId === inv)).toHaveLength(0);
    });
  });
});

describe("old invoices stay the old way", () => {
  it("lists an old invoice with its stored file as before", async () => {
    const inv = await seedInvoice(db, a, { origin: "opentab" });
    await attachToInvoice(db, inv.id, `${a.orgId}/invoices/x.pdf`);
    const e = (await collectPackageDocuments(a.orgId, PERIOD, db, [])).find(
      (x) => x.documentId === inv.id,
    );
    expect(e?.source).toMatchObject({ kind: "stored" });
  });
});
