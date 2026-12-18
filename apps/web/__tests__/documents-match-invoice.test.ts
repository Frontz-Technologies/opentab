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
  contacts,
  documentFlags,
  inboundDocuments,
  invoices,
  INVOICE_STATUS,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { invoice, type InvoiceSpec } from "./helpers/mydata-sync-fixtures";

const { dbHolder, afterMatch } = vi.hoisted(() => ({
  afterMatch: { run: null as null | (() => Promise<void>) },
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

// Lets a test change the invoice between the decision and the link.
vi.mock("@/lib/documents/reconcile", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@/lib/documents/reconcile")>();
  return {
    ...real,
    reconcileDocument: async (
      ...args: Parameters<typeof real.reconcileDocument>
    ) => {
      const found = await real.reconcileDocument(...args);
      await afterMatch.run?.();
      return found;
    },
  };
});

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(async () => "key"),
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { ingestSourceRecord } = await import("../lib/documents");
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
  db().select().from(invoices).where(eq(invoices.orgId, org));
const flagRows = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));

async function seedInvoice(
  org: string,
  values: Partial<typeof invoices.$inferInsert> = {},
) {
  const [contact] = await db()
    .insert(contacts)
    .values({ orgId: org, displayName: "Local client" })
    .returning();
  const [row] = await db()
    .insert(invoices)
    .values({
      orgId: org,
      contactId: contact.id,
      contactName: "Local client",
      issueDate: "2026-03-10",
      ...values,
    })
    .returning();
  return row;
}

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
      invoiceNumber: "A-0030",
      contactVatNumber: "EL987654321",
      total: "124.00",
      taxAmount: "24.00",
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
      .from(inboundDocuments)
      .where(eq(inboundDocuments.orgId, orgId));
    expect(row).toMatchObject({
      matchedInvoiceId: csv.id,
      linkMethod: "vat_number_amount",
    });
  });

  it("links when the invoice holds the amount before withholding", async () => {
    const mine = await seedInvoice(orgId, {
      invoiceNumber: "A 0031",
      contactVatNumber: "987654321",
      total: "1240.00",
      taxAmount: "240.00",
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
      invoiceNumber: "A 0034",
      contactVatNumber: "987654321",
      total: "1040.00",
      taxAmount: "240.00",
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
      invoiceNumber: "INV-0032",
      contactVatNumber: "987654321",
      total: "124.00",
      taxAmount: "24.00",
    });
    const outcome = await ingest(
      orgId,
      issued(32, { series: "INV", aa: "INV-0032" }),
    );
    expect(outcome).toMatchObject({ kind: "linked", invoiceId: mine.id });
  });

  it("raises number_conflict, and creates nothing, for the same number with another total", async () => {
    const mine = await seedInvoice(orgId, {
      invoiceNumber: "A 0033",
      contactVatNumber: "987654321",
      total: "200.00",
    });
    const outcome = await ingest(orgId, issued(33, { aa: "0033" }));
    expect(outcome.kind).toBe("flagged");
    expect(await invoiceRows()).toHaveLength(1);
    const [flag] = await flagRows();
    expect(flag).toMatchObject({
      kind: "number_conflict",
      invoiceId: mine.id,
      expenseId: null,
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
      invoiceNumber: "A 0036",
      contactVatNumber: "987654321",
      total: "124.00",
      taxAmount: "20.67",
    });
    const outcome = await ingest(orgId, issued(36, { aa: "0036" }));
    expect(outcome.kind).toBe("flagged");
    const [flag] = await flagRows();
    expect(flag).toMatchObject({ kind: "number_conflict", invoiceId: mine.id });
    expect(flag.detailJson).toMatchObject({
      documentAmount: "124.00",
      canonicalAmount: "124.00",
      documentVat: "24.00",
      canonicalVat: "20.67",
    });
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.orgId, orgId));
    expect(row.matchedInvoiceId).toBeNull();
  });

  it("flags, and does not link, a cancelled invoice of the same number sent again", async () => {
    const cancelled = await seedInvoice(orgId, {
      invoiceNumber: "A 0035",
      contactVatNumber: "987654321",
      total: "124.00",
      status: INVOICE_STATUS.CANCELLED,
    });
    const outcome = await ingest(orgId, issued(35, { aa: "0035" }));
    expect(outcome.kind).toBe("flagged");
    expect(await invoiceRows()).toHaveLength(1);
    const [flag] = await flagRows();
    expect(flag).toMatchObject({
      kind: "number_conflict",
      invoiceId: cancelled.id,
    });
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.orgId, orgId));
    expect(row.matchedInvoiceId).toBeNull();
  });

  it("raises number_conflict for the same number with another VAT number", async () => {
    await seedInvoice(orgId, {
      invoiceNumber: "A 0034",
      contactVatNumber: "111111111",
      total: "124.00",
    });
    const outcome = await ingest(orgId, issued(34, { aa: "0034" }));
    expect(outcome.kind).toBe("flagged");
    expect(await invoiceRows()).toHaveLength(1);
  });

  it("raises possible_duplicate for the same VAT number and total within 7 days when a number is missing", async () => {
    await seedInvoice(orgId, {
      invoiceNumber: null,
      contactVatNumber: "987654321",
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
      invoiceNumber: null,
      contactVatNumber: "987654321",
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
      invoiceNumber: "A 0037",
      contactVatNumber: "987654321",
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
      invoiceNumber: "A 0050",
      contactVatNumber: "987654321",
      total: "124.00",
      taxAmount: "24.00",
      status: INVOICE_STATUS.CANCELLED,
    });
    // The same number once normalised: the stored numbers are unique per org.
    const live = await seedInvoice(orgId, {
      invoiceNumber: "A0050",
      contactVatNumber: "987654321",
      total: "124.00",
      taxAmount: "24.00",
    });
    const outcome = await ingest(orgId, issued(50, { aa: "0050" }));
    expect(outcome).toMatchObject({ kind: "linked", invoiceId: live.id });
  });
});

describe("a sale is checked again under the invoice lock before it is linked", () => {
  it.each([
    ["total", { total: "130.00", taxAmount: "24.00" }],
    ["VAT", { total: "124.00", taxAmount: "0.00" }],
    ["number", { invoiceNumber: "B 0099" }],
    ["client VAT number", { contactVatNumber: "111222333" }],
    ["status (cancelled)", { status: INVOICE_STATUS.CANCELLED }],
  ])(
    "flags instead of linking when the invoice %s changed after the match",
    async (_name, edit) => {
      const mine = await seedInvoice(orgId, {
        invoiceNumber: "A 0040",
        contactVatNumber: "987654321",
        total: "124.00",
        taxAmount: "24.00",
      });
      afterMatch.run = async () => {
        await db().update(invoices).set(edit).where(eq(invoices.id, mine.id));
      };
      try {
        const outcome = await ingest(orgId, issued(40, { aa: "0040" }));
        expect(outcome.kind).toBe("flagged");
      } finally {
        afterMatch.run = null;
      }
      const [row] = await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.orgId, orgId));
      expect(row.matchedInvoiceId).toBeNull();
      expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
      expect(await flagRows()).toMatchObject([
        { kind: "number_conflict", invoiceId: mine.id },
      ]);
    },
  );
});
