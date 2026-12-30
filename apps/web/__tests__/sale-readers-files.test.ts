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
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { asRole, createTestDb, resetRole } from "@opentab/db/test-utils";
import {
  activities,
  documentAttachments,
  documentFlags,
  files,
  inboundDocuments,
  organisations,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { ACTIVITY_TYPE } from "@/lib/entities";
import { seedSaleDocument } from "./helpers/sale-document-fixtures";
import { storedRow } from "./helpers/documents-fixtures";
import { seedOrgWithUser } from "./helpers/accountant-package-fixture";

const { dbHolder, storage, beforeLock } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  storage: { deleted: [] as string[] },
  // Runs inside the attach transaction, just before it locks the sale.
  beforeLock: { run: null as null | ((tx: unknown) => Promise<void>) },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(
    async (orgId: string, sha: string) => `${orgId}/sources/${sha}.pdf`,
  ),
  deleteStoredFile: vi.fn(async (key: string) => {
    storage.deleted.push(key);
  }),
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));

vi.mock("@/lib/documents/link", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/documents/link")>();
  return {
    ...real,
    lockRecordAndTarget: (async (tx: unknown, ...rest: unknown[]) => {
      await beforeLock.run?.(tx);
      return (real.lockRecordAndTarget as (...a: unknown[]) => unknown)(
        tx,
        ...rest,
      );
    }) as typeof real.lockRecordAndTarget,
  };
});

import { serialReentrantLock } from "./helpers/org-lock-stub";

vi.mock("@/lib/documents/lock", () => ({
  withOrgLock: serialReentrantLock(),
}));

import {
  linkedTargetHasFile,
  stageSourceFile,
  storeAndAttachFile,
} from "@/lib/documents";
import { resolveFlag } from "@/lib/documents/flags";
import { deleteUnusedFiles } from "@/lib/expenses/expense-files";
import {
  listBatchInvoices,
  listBulkBatches,
} from "@/lib/country/providers/gr/integrations/mydata/inbound/bulk-history";
import {
  confirmMarkPaid,
  previewMarkPaid,
} from "@/lib/country/providers/gr/integrations/mydata/inbound/mark-paid";
import { repairableRows } from "@/lib/country/providers/gr/integrations/mydata/inbound/repair-filter";
import { attachFile } from "@/lib/books";

type Db = Awaited<ReturnType<typeof createTestDb>>["db"];
const SALES = ["invoice", "credit_note"] as const;
const BYTES = Buffer.from("%PDF-1.4 a sale");
const SHA = createHash("sha256").update(BYTES).digest("hex");

let teardown: () => Promise<void>;
let db: Db;
let n = 0;

beforeAll(async () => {
  const ctx = await createTestDb();
  db = ctx.db;
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});

describe.each(["owner", "app"] as const)("sale files as %s", (who) => {
  let a: Awaited<ReturnType<typeof seedOrgWithUser>>;
  let b: Awaited<ReturnType<typeof seedOrgWithUser>>;
  beforeAll(async () => {
    a = await seedOrgWithUser(db, `sf-a-${who}`);
    b = await seedOrgWithUser(db, `sf-b-${who}`);
  });
  beforeEach(async () => {
    storage.deleted.length = 0;
    beforeLock.run = null;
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
  const fileOf = (orgId: string) =>
    seed(async () => {
      const [f] = await db
        .insert(files)
        .values({
          orgId,
          storageKey: `${orgId}/sales/${++n}.pdf`,
          sha256: String(++n).padStart(64, "0"),
          mimeType: "application/pdf",
          size: 3,
          originalName: "x.pdf",
        })
        .returning();
      return f;
    });
  const attachments = (documentId: string) =>
    db
      .select()
      .from(documentAttachments)
      .where(eq(documentAttachments.documentId, documentId));
  /** A fetched file waiting for a sale: the source row is linked to the sale. */
  const linkedRow = (documentId: string) =>
    seed(() =>
      storedRow(db, a.orgId, {
        documentId,
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        filePath: null,
      }),
    );

  describe("attaching a file to a sale", () => {
    it("refuses a document of another organisation and writes nothing", async () => {
      const mine = await fileOf(a.orgId);
      const foreign = await seed(() =>
        seedSaleDocument(db, b.orgId, { number: `AF ${n++} ${who}` }),
      );
      await expect(
        attachFile(db, {
          orgId: a.orgId,
          documentId: foreign,
          fileId: mine.id,
          provenance: "original",
        }),
      ).rejects.toThrow();
      expect(await seed(() => attachments(foreign))).toEqual([]);
    });

    it("refuses a file of another organisation and writes nothing", async () => {
      const doc = await seed(() =>
        seedSaleDocument(db, a.orgId, { number: `AG ${n++} ${who}` }),
      );
      const foreign = await fileOf(b.orgId);
      await expect(
        attachFile(db, {
          orgId: a.orgId,
          documentId: doc,
          fileId: foreign.id,
          provenance: "original",
        }),
      ).rejects.toThrow();
      expect(await seed(() => attachments(doc))).toEqual([]);
    });

    it("attaches its own file once, as the original", async () => {
      const doc = await seed(() =>
        seedSaleDocument(db, a.orgId, { number: `AH ${n++} ${who}` }),
      );
      const mine = await fileOf(a.orgId);
      const input = {
        orgId: a.orgId,
        documentId: doc,
        fileId: mine.id,
        provenance: "original" as const,
      };
      await attachFile(db, input);
      await attachFile(db, input);
      expect(
        (await seed(() => attachments(doc))).map((r) => r.provenance),
      ).toEqual(["original"]);
    });
  });

  describe("a fetched file for a linked sale", () => {
    const store = (id: string, kinds: readonly ("invoice" | "credit_note")[]) =>
      storeAndAttachFile(
        a.orgId,
        id,
        BYTES,
        "a.pdf",
        "application/pdf",
        false,
        kinds,
      );

    it("goes to file and document_attachment, and the row keeps it", async () => {
      const doc = await seed(() =>
        seedSaleDocument(db, a.orgId, { number: `SA ${n++} ${who}` }),
      );
      const row = await linkedRow(doc);
      expect(await store(row.id, SALES)).toBe("attached");
      const [attached] = await attachments(doc);
      expect(attached.provenance).toBe("original");
      const [stored] = await db
        .select()
        .from(files)
        .where(and(eq(files.orgId, a.orgId), eq(files.id, attached.fileId)));
      expect(stored).toMatchObject({
        sha256: SHA,
        storageKey: `${a.orgId}/sources/${SHA}.pdf`,
      });
      const [after] = await db
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, row.id));
      expect(after.filePath).toBe(stored.storageKey);
      // A second run changes nothing.
      expect(await store(row.id, SALES)).toBe("already_has_file");
      expect(await attachments(doc)).toHaveLength(1);
    });

    it("leaves a file the person added alone", async () => {
      const doc = await seed(() =>
        seedSaleDocument(db, a.orgId, { number: `SB ${n++} ${who}` }),
      );
      const own = await fileOf(a.orgId);
      await seed(() =>
        db.insert(documentAttachments).values({
          orgId: a.orgId,
          documentId: doc,
          fileId: own.id,
          provenance: "manual",
        }),
      );
      const row = await linkedRow(doc);
      expect(await store(row.id, SALES)).toBe("skipped_user_file");
      expect(await attachments(doc)).toHaveLength(1);
    });

    it("does nothing when the row is linked to another sale before the lock", async () => {
      const [doc, other] = await seed(async () => [
        await seedSaleDocument(db, a.orgId, { number: `SG ${n++} ${who}` }),
        await seedSaleDocument(db, a.orgId, { number: `SH ${n++} ${who}` }),
      ]);
      const row = await linkedRow(doc);
      beforeLock.run = async (tx) => {
        beforeLock.run = null;
        await (tx as typeof db)
          .update(inboundDocuments)
          .set({ documentId: other })
          .where(eq(inboundDocuments.id, row.id));
      };
      expect(await store(row.id, SALES)).toBe("gone");
      expect(await attachments(doc)).toEqual([]);
      expect(await attachments(other)).toEqual([]);
    });

    it("does nothing while the kind is off: the old way", async () => {
      const doc = await seed(() =>
        seedSaleDocument(db, a.orgId, { number: `SC ${n++} ${who}` }),
      );
      const row = await linkedRow(doc);
      expect(await store(row.id, [])).toBe("gone");
      expect(await attachments(doc)).toEqual([]);
    });

    it("does nothing for a kind the readers do not know yet", async () => {
      const doc = await seed(() =>
        seedSaleDocument(db, a.orgId, { number: `SE ${n++} ${who}` }),
      );
      const row = await linkedRow(doc);
      expect(await store(row.id, ["credit_note"])).toBe("gone");
      expect(await attachments(doc)).toEqual([]);
    });

    it("tells linkedTargetHasFile from the document's attachments", async () => {
      const doc = await seed(() =>
        seedSaleDocument(db, a.orgId, { number: `SD ${n++} ${who}` }),
      );
      const row = await linkedRow(doc);
      expect(await linkedTargetHasFile(a.orgId, row.id, SALES)).toBe(false);
      await attachFile(db, {
        orgId: a.orgId,
        documentId: doc,
        fileId: (await fileOf(a.orgId)).id,
        provenance: "original",
      });
      expect(await linkedTargetHasFile(a.orgId, row.id, SALES)).toBe(true);
      expect(await linkedTargetHasFile(a.orgId, row.id, [])).toBe(false);
    });
  });

  it("stages no mailbox file whose bytes a document of the organisation holds", async () => {
    const held = Buffer.from("%PDF-1.4 held by a sale");
    await seed(async () => {
      await db.insert(files).values({
        orgId: a.orgId,
        storageKey: `${a.orgId}/sales/held.pdf`,
        sha256: createHash("sha256").update(held).digest("hex"),
        mimeType: "application/pdf",
        size: held.length,
        originalName: "held.pdf",
      });
    });
    const input = {
      buffer: held,
      name: "held.pdf",
      mimeType: "application/pdf" as const,
      externalRef: `mail-${who}`,
      mailDate: "2026-03-10",
    };
    expect(await stageSourceFile(a.orgId, input)).toEqual({
      kind: "duplicate",
    });
    // The same bytes in another organisation are not a duplicate there.
    expect((await seed(() => stageSourceFile(b.orgId, input))).kind).toBe(
      "staged",
    );
  });

  it("deletes no stored file a document still holds, but one nobody holds", async () => {
    const held = await fileOf(a.orgId);
    await deleteUnusedFiles(a.orgId, [held.storageKey]);
    expect(storage.deleted).toEqual([]);
    await deleteUnusedFiles(a.orgId, [`${a.orgId}/sales/nobody.pdf`]);
    expect(storage.deleted).toEqual([`${a.orgId}/sales/nobody.pdf`]);
  });

  it("settles a flag on a sale once", async () => {
    const sale = await seed(() =>
      seedSaleDocument(db, a.orgId, { number: `CD ${n++} ${who}` }),
    );
    const flag = await seed(async () => {
      const [f] = await db
        .insert(documentFlags)
        .values({ orgId: a.orgId, kind: "source_review", documentId: sale })
        .returning();
      return f;
    });
    expect(await resolveFlag(a.orgId, flag.id, "dismiss")).toEqual({
      kind: "dismissed",
    });
    expect(await resolveFlag(a.orgId, flag.id, "dismiss")).toEqual({
      kind: "not_found",
    });
  });

  describe("the history of a bulk mark as paid", () => {
    const CUTOFF = "2026-04-01";
    const TODAY = "2026-12-25";
    const batchOf = (
      ids: string[],
      batchId: string,
      orgId = a.orgId,
      type: string = ACTIVITY_TYPE.INVOICE_PAID,
    ) =>
      seed(() =>
        db.insert(activities).values(
          ids.map((entityId) => ({
            orgId,
            entityType: "invoice",
            entityId,
            type,
            payload: { batchId },
          })),
        ),
      );
    /** A real batch: the preview and confirm the action calls, over external sales in `document`. */
    const markPaid = (orgId: string, userId: string) =>
      seed(async () => {
        const preview = await previewMarkPaid(orgId, CUTOFF, ["invoice"]);
        const result = await confirmMarkPaid(orgId, userId, CUTOFF, preview, {
          today: TODAY,
          kinds: ["invoice"],
        });
        if (result.status !== "done") throw new Error("batch not written");
        return result.batchId;
      });

    it("lists the documents of a batch with stored number, name, total and currency", async () => {
      const ids = await seed(async () => [
        await seedSaleDocument(db, a.orgId, {
          number: `H2 ${who}`,
          issuer: "external",
          origin: "integration",
          integration: "mydata",
          counterpartyName: "Ελληνικά Έργα",
        }),
        await seedSaleDocument(db, a.orgId, {
          number: `H1 ${who}`,
          issuer: "external",
          origin: "integration",
          integration: "mydata",
          counterpartyName: "Beta",
          currencyCode: "USD",
          exchangeRate: "0.92",
        }),
      ]);
      const batchId = await markPaid(a.orgId, a.userId);
      const [batch] = await listBulkBatches(a.orgId);
      expect(batch).toMatchObject({
        batchId,
        cutoff: CUTOFF,
        count: 2,
        total: "238.08",
        currency: "EUR",
      });
      const page = await listBatchInvoices(a.orgId, batchId, 1, ["invoice"]);
      expect(page.total).toBe(2);
      expect(page.invoices).toEqual([
        {
          id: ids[1],
          number: `H1 ${who}`,
          client: "Beta",
          total: "124.00",
          currency: "USD",
        },
        {
          id: ids[0],
          number: `H2 ${who}`,
          client: "Ελληνικά Έργα",
          total: "124.00",
          currency: "EUR",
        },
      ]);
    });

    it("keeps the currency of the batch after the organisation changes it", async () => {
      await seed(() =>
        seedSaleDocument(db, a.orgId, {
          number: `H6 ${who}`,
          issuer: "external",
          origin: "integration",
          integration: "mydata",
        }),
      );
      const batchId = await markPaid(a.orgId, a.userId);
      await seed(() =>
        db
          .update(organisations)
          .set({ defaultCurrency: "USD" })
          .where(eq(organisations.id, a.orgId)),
      );
      const batch = (await listBulkBatches(a.orgId)).find(
        (x) => x.batchId === batchId,
      );
      expect(batch).toMatchObject({ currency: "EUR" });
    });

    it("shows neither the batch nor its documents to another organisation", async () => {
      await seed(() =>
        seedSaleDocument(db, b.orgId, {
          number: `H3 ${who}`,
          issuer: "external",
          origin: "integration",
          integration: "mydata",
        }),
      );
      const foreign = await markPaid(b.orgId, b.userId);
      expect(
        (await listBulkBatches(a.orgId)).map((x) => x.batchId),
      ).not.toContain(foreign);
      expect(await listBatchInvoices(a.orgId, foreign, 1, ["invoice"])).toEqual(
        { invoices: [], total: 0 },
      );
    });

    it("shows no document of another organisation that an activity names", async () => {
      const foreign = await seed(() =>
        seedSaleDocument(db, b.orgId, { number: `H5 ${who}` }),
      );
      await batchOf(
        [foreign],
        `named-${who}`,
        a.orgId,
        ACTIVITY_TYPE.DOCUMENT_PAID,
      );
      const page = await listBatchInvoices(a.orgId, `named-${who}`, 1, [
        "invoice",
      ]);
      expect(page.invoices).toEqual([]);
    });

    it("reads the old table while the kind is off", async () => {
      const doc = await seed(() =>
        seedSaleDocument(db, a.orgId, { number: `H4 ${who}` }),
      );
      await batchOf([doc], `old-${who}`);
      expect(
        (await listBatchInvoices(a.orgId, `old-${who}`, 1, [])).invoices,
      ).toEqual([]);
    });
  });

  it("repairs no source record that is linked to a document", async () => {
    const doc = await seed(() =>
      seedSaleDocument(db, a.orgId, { number: `RP ${n++} ${who}` }),
    );
    const row = await seed(() =>
      storedRow(db, a.orgId, {
        source: "mydata_transmitted",
        rawPayloadJson: { invoiceHeader: { invoiceType: "5.1" } },
      }),
    );
    const cursor = { attempts: {} } as never;
    const ids = async () =>
      (
        await db
          .select({ id: inboundDocuments.id })
          .from(inboundDocuments)
          .where(repairableRows(a.orgId, "transmitted", cursor))
      ).map((r) => r.id);
    expect(await ids()).toContain(row.id);
    await seed(() =>
      db
        .update(inboundDocuments)
        .set({ documentId: doc })
        .where(eq(inboundDocuments.id, row.id)),
    );
    expect(await ids()).not.toContain(row.id);
  });
});
