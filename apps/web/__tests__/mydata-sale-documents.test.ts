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
  inboxItems,
  organisations,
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
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(
    importOriginal,
    undefined,
    {
      getFile: vi.fn(),
      deleteStoredFile: vi.fn(),
    },
  ),
);
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { dispatchInvoice } = await import(`${base}/record-dispatch`);
const { emptyCounts } = await import(`${base}/counts`);
const { saleReading } = await import(`${base}/sale-document-input`);

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;
const ctx = () => ({
  orgId,
  direction: "transmitted" as const,
  startDate: "2000-01-01",
  dryRun: false,
  counts: emptyCounts(),
});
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
  db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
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
      ctx(),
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
    const [row] = await db().select().from(inboxItems);
    expect(row.documentId).toBe(d.id);
  });

  it("counts deductions as kept back: 119.00 owed", async () => {
    await dispatchInvoice(
      ctx(),
      sale(2, { summary: { totalDeductionsAmount: "5.00" } }),
    );
    const [d] = await docs();
    expect(d.payableTotal).toBe("119.00");
    expect(d.withholdingTotal).toBe("5.00");
  });

  it("builds nothing when more is kept back than owed", async () => {
    const c = ctx();
    await dispatchInvoice(
      c,
      sale(3, { summary: { totalWithheldAmount: "124.01" } }),
    ).catch(() => undefined);
    expect(await docs()).toHaveLength(0);
  });

  it("refuses in one order: line totals, then currency, then what is kept back", () => {
    const row = { currency: "USD" } as never;
    const kept = { totalWithheldAmount: "999999.00" };
    const refusal = (spec: InvoiceSpec) => {
      try {
        saleReading(row, sale(9, spec), "credit_note");
      } catch (e) {
        return (e as { code: string }).code;
      }
    };
    expect(refusal({ summary: { ...kept, totalNetValue: "1.00" } })).toBe(
      "totals_mismatch",
    );
    expect(refusal({ summary: kept })).toBe("currency_not_eur");
  });

  it("refuses what is kept back before the organisation's currency", async () => {
    await db()
      .update(organisations)
      .set({ defaultCurrency: "USD" })
      .where(eq(organisations.id, orgId));
    const over = { totalWithheldAmount: "124.01" };

    await expect(
      dispatchInvoice(ctx(), sale(7, { summary: over })),
    ).rejects.toMatchObject({ code: "kept_back_exceeds_total" });
    await expect(dispatchInvoice(ctx(), sale(8))).rejects.toMatchObject({
      code: "org_currency_not_eur",
    });
    expect(await docs()).toHaveLength(0);
  });

  it("the same page twice: one document, one payment on the spot", async () => {
    const paid = sale(4, { paymentTypes: ["3"] });
    await dispatchInvoice(ctx(), paid);
    await dispatchInvoice(ctx(), paid);
    const all = await docs();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ paidTotal: "124.00" });
    expect(await pays()).toHaveLength(1);
  });

  it("a credit note links to its invoice and an own credit note is not built twice", async () => {
    await dispatchInvoice(ctx(), sale(5));
    await dispatchInvoice(
      ctx(),
      sale(6, { type: "5.1", correlated: [sale(5).mark] }),
    );
    const all = await docs();
    expect(all.map((d) => d.kind).sort()).toEqual(["credit_note", "invoice"]);
    const links = await db().select().from(documentLinks);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ type: "credits" });
  });

  it("another organisation's documents are untouched", async () => {
    await dispatchInvoice(ctx(), sale(7));
    const first = orgId;
    orgId = await seedOrg(db(), `sale-doc-other-${++slug}`);
    await dispatchInvoice(ctx(), sale(7));
    expect(await docs()).toHaveLength(1);
    orgId = first;
    expect(await docs()).toHaveLength(1);
  });

  it("an exempt line (category 7) of a sale issued elsewhere is stored without a reason, never an invented one", async () => {
    await dispatchInvoice(
      ctx(),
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
    await dispatchInvoice(
      ctx(),
      sale(7, { counterpartVat: "123456789", counterpartCountry: "US" }),
    );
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
});
