import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  documents,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { seedInvoice as seedSale, seedOrg } from "./helpers/documents-fixtures";
import { invoice, type InvoiceSpec } from "./helpers/mydata-sync-fixtures";

const { dbHolder, afterMatch } = vi.hoisted(() => ({
  afterMatch: { run: null as null | ((db: never) => Promise<void>) },
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

// Lets a test change the invoice between the decision and the link.
vi.mock("@/lib/inbox/reconcile", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/reconcile")>();
  return {
    ...real,
    reconcileDocument: async (
      ...args: Parameters<typeof real.reconcileDocument>
    ) => {
      const found = await real.reconcileDocument(...args);
      // The open scope's db: the base db would wait for the scope to end.
      await afterMatch.run?.(args[0] as never);
      return found;
    },
  };
});

vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(importOriginal),
);

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { ingestSourceRecord } = await import("../lib/inbox");
const { toSourceRecord } = await import(`${base}/mapper`);

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

const db = () => dbHolder.current;
const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;
const issued = (n: number, spec: InvoiceSpec = {}) =>
  invoice(mark(n), { counterpartVat: "987654321", ...spec });

/** Ingest with no invoice builder: an unmatched issued record stays unmatched. */
const ingest = (org: string, doc: ReturnType<typeof invoice>) =>
  ingestSourceRecord(org, toSourceRecord(doc, "transmitted"));

const invoiceRows = (org = orgId) =>
  db().select().from(documents).where(eq(documents.orgId, org));
const flagRows = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));

/** A local sale: no VAT unless the test gives it. */
const seedInvoice = (
  org: string,
  {
    total = "0.00",
    vat = "0.00",
    ...over
  }: Parameters<typeof seedSale>[2] = {},
) => seedSale(db(), org, { total, vat, ...over });

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `issued-match-${++slug}`);
});

describe("issued document matches an invoice that exists", () => {
  it("links an invoice with the same number, VAT number and total (CSV or typed in)", async () => {
    const csv = await seedInvoice(orgId, {
      number: "A-0030",
      counterpartyTaxId: "EL987654321",
      total: "124.00",
      vat: "24.00",
      importIdempotencyKey: "csv-key",
    });
    const outcome = await ingest(
      orgId,
      issued(30, { series: "A", aa: "0030" }),
    );
    expect(outcome).toMatchObject({ kind: "linked", invoiceId: csv.id });
    expect(await invoiceRows()).toHaveLength(1);
    const [row] = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.orgId, orgId));
    expect(row).toMatchObject({
      documentId: csv.id,
      linkMethod: "vat_number_amount",
    });
  });

  it("links when the invoice holds the amount before withholding", async () => {
    const mine = await seedInvoice(orgId, {
      number: "A 0031",
      counterpartyTaxId: "987654321",
      total: "1240.00",
      vat: "240.00",
    });
    const outcome = await ingest(
      orgId,
      issued(31, {
        aa: "0031",
        lines: [{ net: "1000.00", vat: "240.00", cat: "1" }],
        gross: "1040.00",
        summary: { totalWithheldAmount: "200.00" },
      }),
    );
    expect(outcome).toMatchObject({ kind: "linked", invoiceId: mine.id });
  });

  it("links when the invoice holds the amount after withholding", async () => {
    const mine = await seedInvoice(orgId, {
      number: "A 0034",
      counterpartyTaxId: "987654321",
      total: "1040.00",
      vat: "240.00",
    });
    const outcome = await ingest(
      orgId,
      issued(34, {
        aa: "0034",
        lines: [{ net: "1000.00", vat: "240.00", cat: "1" }],
        gross: "1040.00",
        summary: { totalWithheldAmount: "200.00" },
      }),
    );
    expect(outcome).toMatchObject({ kind: "linked", invoiceId: mine.id });
  });

  it("links by the bare number when the series is not part of the local number", async () => {
    const mine = await seedInvoice(orgId, {
      number: "INV-0032",
      counterpartyTaxId: "987654321",
      total: "124.00",
      vat: "24.00",
    });
    const outcome = await ingest(
      orgId,
      issued(32, { series: "INV", aa: "INV-0032" }),
    );
    expect(outcome).toMatchObject({ kind: "linked", invoiceId: mine.id });
  });

  it("raises number_conflict, and creates nothing, for the same number with another total", async () => {
    const mine = await seedInvoice(orgId, {
      number: "A 0033",
      counterpartyTaxId: "987654321",
      total: "200.00",
    });
    const outcome = await ingest(orgId, issued(33, { aa: "0033" }));
    expect(outcome.kind).toBe("flagged");
    expect(await invoiceRows()).toHaveLength(1);
    const [flag] = await flagRows();
    expect(flag).toMatchObject({
      kind: "number_conflict",
      documentId: mine.id,
      status: "open",
    });
    expect(flag.detailJson).toMatchObject({
      documentAmount: "124.00",
      canonicalAmount: "200.00",
      documentVat: "24.00",
      canonicalVat: "0.00",
    });
  });

  it("flags, and does not link, an invoice of the same number and total whose VAT differs", async () => {
    const mine = await seedInvoice(orgId, {
      number: "A 0036",
      counterpartyTaxId: "987654321",
      total: "124.00",
      vat: "20.67",
    });
    const outcome = await ingest(orgId, issued(36, { aa: "0036" }));
    expect(outcome.kind).toBe("flagged");
    const [flag] = await flagRows();
    expect(flag).toMatchObject({
      kind: "number_conflict",
      documentId: mine.id,
    });
    expect(flag.detailJson).toMatchObject({
      documentAmount: "124.00",
      canonicalAmount: "124.00",
      documentVat: "24.00",
      canonicalVat: "20.67",
    });
    const [row] = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.orgId, orgId));
    expect(row.documentId).toBeNull();
  });

  it("flags, and does not link, a cancelled invoice of the same number sent again", async () => {
    const cancelled = await seedInvoice(orgId, {
      number: "A 0035",
      counterpartyTaxId: "987654321",
      total: "124.00",
      status: "void",
    });
    const outcome = await ingest(orgId, issued(35, { aa: "0035" }));
    expect(outcome.kind).toBe("flagged");
    expect(await invoiceRows()).toHaveLength(1);
    const [flag] = await flagRows();
    expect(flag).toMatchObject({
      kind: "number_conflict",
      documentId: cancelled.id,
    });
    const [row] = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.orgId, orgId));
    expect(row.documentId).toBeNull();
  });

  it("raises number_conflict for the same number with another VAT number", async () => {
    await seedInvoice(orgId, {
      number: "A 0034",
      counterpartyTaxId: "111111111",
      total: "124.00",
    });
    const outcome = await ingest(orgId, issued(34, { aa: "0034" }));
    expect(outcome.kind).toBe("flagged");
    expect(await invoiceRows()).toHaveLength(1);
  });

  it("raises possible_duplicate for the same VAT number and total within 7 days when a number is missing", async () => {
    await seedInvoice(orgId, {
      number: null,
      status: "draft",
      counterpartyTaxId: "987654321",
      total: "124.00",
      issueDate: "2026-03-12",
    });
    const outcome = await ingest(
      orgId,
      issued(35, { aa: "0035", date: "2026-03-10" }),
    );
    expect(outcome.kind).toBe("flagged");
    expect((await flagRows())[0]?.kind).toBe("possible_duplicate");
    expect(await invoiceRows()).toHaveLength(1);
  });

  it("does not call it a duplicate when the dates are far apart", async () => {
    await seedInvoice(orgId, {
      number: null,
      status: "draft",
      counterpartyTaxId: "987654321",
      total: "124.00",
      issueDate: "2026-05-01",
    });
    const outcome = await ingest(orgId, issued(36, { date: "2026-03-10" }));
    expect(outcome.kind).toBe("unmatched");
    expect(await flagRows()).toHaveLength(0);
  });

  it("never matches the invoices of another organisation", async () => {
    const other = await seedOrg(db(), `issued-other-${slug}`);
    await seedInvoice(other, {
      number: "A 0037",
      counterpartyTaxId: "987654321",
      total: "124.00",
    });
    const outcome = await ingest(orgId, issued(37, { aa: "0037" }));
    expect(outcome.kind).toBe("unmatched");
    expect(await flagRows()).toHaveLength(0);
    expect(await invoiceRows(other)).toHaveLength(1);
    expect(await invoiceRows()).toHaveLength(0);
  });

  it("creates nothing for an issued record that matches nothing", async () => {
    const outcome = await ingest(orgId, issued(38));
    expect(outcome.kind).toBe("unmatched");
    expect(await invoiceRows()).toHaveLength(0);
  });
});

describe("a cancelled and a live invoice with the same number", () => {
  it("links the live one", async () => {
    await seedInvoice(orgId, {
      number: "A 0050",
      counterpartyTaxId: "987654321",
      total: "124.00",
      vat: "24.00",
      status: "void",
    });
    // The same number once normalised: the stored numbers are unique per org.
    const live = await seedInvoice(orgId, {
      number: "A0050",
      counterpartyTaxId: "987654321",
      total: "124.00",
      vat: "24.00",
    });
    const outcome = await ingest(orgId, issued(50, { aa: "0050" }));
    expect(outcome).toMatchObject({ kind: "linked", invoiceId: live.id });
  });
});

describe("a sale is checked again under the invoice lock before it is linked", () => {
  it.each([
    [
      "total",
      {
        lineNetTotal: "106.00",
        taxExclusiveTotal: "106.00",
        taxInclusiveTotal: "130.00",
        payableTotal: "130.00",
      },
    ],
    [
      "VAT",
      { lineNetTotal: "124.00", taxExclusiveTotal: "124.00", vatTotal: "0.00" },
    ],
    ["number", { number: "B 0099" }],
    ["client VAT number", { counterpartyTaxId: "111222333" }],
    ["status (cancelled)", { status: "void" }],
  ])(
    "flags instead of linking when the invoice %s changed after the match",
    async (_name, edit) => {
      const mine = await seedInvoice(orgId, {
        number: "A 0040",
        counterpartyTaxId: "987654321",
        total: "124.00",
        vat: "24.00",
      });
      afterMatch.run = async (tx: ReturnType<typeof db>) => {
        await tx.update(documents).set(edit).where(eq(documents.id, mine.id));
      };
      try {
        const outcome = await ingest(orgId, issued(40, { aa: "0040" }));
        expect(outcome.kind).toBe("flagged");
      } finally {
        afterMatch.run = null;
      }
      const [row] = await db()
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.orgId, orgId));
      expect(row.documentId).toBeNull();
      expect(row.status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
      expect(await flagRows()).toMatchObject([
        { kind: "number_conflict", documentId: mine.id },
      ]);
    },
  );
});
