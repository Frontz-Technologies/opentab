import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  documentLineTaxes,
  documentLinks,
  documents,
  inboundDocuments,
  invoices,
  payments,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { seedSaleDocument } from "./helpers/sale-document-fixtures";
import { invoice, type InvoiceSpec } from "./helpers/mydata-sync-fixtures";

// Synced sales stored in `document`: amounts as recorded, no tax call.
const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { dispatchInvoice } = await import(`${base}/record-dispatch`);
const { emptyCounts } = await import(`${base}/counts`);

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const ctx = (documentKinds: ("invoice" | "credit_note")[]) => ({
  orgId,
  direction: "transmitted" as const,
  startDate: "2000-01-01",
  dryRun: false,
  counts: emptyCounts(),
  documentKinds,
});
const BOTH = ["invoice", "credit_note"] as ("invoice" | "credit_note")[];
const sale = (n: number, spec: InvoiceSpec = {}) =>
  invoice(`400000000${String(n).padStart(6, "0")}`, {
    counterpartVat: "987654321",
    date: "2026-03-10",
    aa: String(n),
    series: "A",
    ...spec,
  });
const docs = () =>
  db().select().from(documents).where(eq(documents.orgId, orgId));
const rows = () =>
  db().select().from(inboundDocuments).where(eq(inboundDocuments.orgId, orgId));
const pays = () =>
  db().select().from(payments).where(eq(payments.orgId, orgId));

beforeAll(async () => {
  const c = await createTestDb();
  dbHolder.current = c.db;
  teardown = c.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `sale-doc-${++slug}`);
});

describe("an issued sale of the sync as a document", () => {
  it("keeps the recorded amounts; withheld tax lowers the payable total", async () => {
    await dispatchInvoice(
      ctx(BOTH),
      sale(1, {
        lines: [{ net: "1000.00", vat: "240.00", cat: "1" }],
        summary: { totalWithheldAmount: "200.00" },
      }),
    );
    const [d] = await docs();
    expect(d).toMatchObject({
      kind: "invoice",
      issuer: "external",
      origin: "integration",
      status: "issued",
      taxInclusiveTotal: "1240.00",
      withholdingTotal: "200.00",
      payableTotal: "1040.00",
      paidTotal: "0.00",
    });
    const [row] = await db().select().from(inboundDocuments);
    expect(row.documentId).toBe(d.id);
  });

  it("counts deductions as kept back: 119.00 owed", async () => {
    await dispatchInvoice(
      ctx(BOTH),
      sale(2, { summary: { totalDeductionsAmount: "5.00" } }),
    );
    const [d] = await docs();
    expect(d.payableTotal).toBe("119.00");
    expect(d.withholdingTotal).toBe("5.00");
  });

  it("builds nothing when more is kept back than owed", async () => {
    const c = ctx(BOTH);
    await dispatchInvoice(
      c,
      sale(3, { summary: { totalWithheldAmount: "124.01" } }),
    ).catch(() => undefined);
    expect(await docs()).toHaveLength(0);
  });

  it("the same page twice: one document, one payment on the spot", async () => {
    const paid = sale(4, { paymentTypes: ["3"] });
    await dispatchInvoice(ctx(BOTH), paid);
    await dispatchInvoice(ctx(BOTH), paid);
    const all = await docs();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ paidTotal: "124.00" });
    expect(await pays()).toHaveLength(1);
  });

  it("a credit note links to its invoice and an own credit note is not built twice", async () => {
    await dispatchInvoice(ctx(BOTH), sale(5));
    await dispatchInvoice(
      ctx(BOTH),
      sale(6, { type: "5.1", correlated: [sale(5).mark] }),
    );
    const all = await docs();
    expect(all.map((d) => d.kind).sort()).toEqual(["credit_note", "invoice"]);
    const links = await db().select().from(documentLinks);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ type: "credits" });
  });

  it("another organisation's documents are untouched", async () => {
    await dispatchInvoice(ctx(BOTH), sale(7));
    const first = orgId;
    orgId = await seedOrg(db(), `sale-doc-other-${++slug}`);
    await dispatchInvoice(ctx(BOTH), sale(7));
    expect(await docs()).toHaveLength(1);
    orgId = first;
    expect(await docs()).toHaveLength(1);
  });

  it("an exempt line (category 7) of a sale issued elsewhere is stored without a reason, never an invented one", async () => {
    await dispatchInvoice(
      ctx(BOTH),
      sale(9, { lines: [{ net: "100.00", vat: "0.00", cat: "7" }] }),
    );
    const [doc] = await docs();
    expect(doc).toMatchObject({ issuer: "external", payableTotal: "100.00" });
    const taxes = await db()
      .select()
      .from(documentLineTaxes)
      .where(eq(documentLineTaxes.orgId, orgId));
    expect(taxes).toMatchObject([
      { categoryCode: "E", exemptionReasonCode: null, amount: "0.00" },
    ]);
  });

  it("links a synced sale of a US client to the invoice typed for it, no card", async () => {
    const typed = await seedSaleDocument(db(), orgId, {
      number: "A 7",
      counterpartyTaxId: "123456789",
      counterpartyCountry: "US",
    });
    const kinds = (await import("@/lib/documents/read-kinds"))
      .DOCUMENT_READ_KINDS as string[];
    kinds.push("invoice", "credit_note");
    try {
      await dispatchInvoice(
        ctx(BOTH),
        sale(7, { counterpartVat: "123456789", counterpartCountry: "US" }),
      );
    } finally {
      kinds.length = 0;
    }
    expect(await docs()).toHaveLength(1);
    expect((await docs())[0].id).toBe(typed);
    const [row] = await rows();
    expect(row).toMatchObject({ documentId: typed, status: 2 });
    expect(
      await db()
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.orgId, orgId)),
    ).toHaveLength(0);
  });

  it("with the kinds off the old invoice is built and no document", async () => {
    await dispatchInvoice(ctx([]), sale(8));
    expect(await docs()).toHaveLength(0);
    expect(
      await db().select().from(invoices).where(eq(invoices.orgId, orgId)),
    ).toHaveLength(1);
  });
});
