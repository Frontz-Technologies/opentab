import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import {
  purchasesOf,
  purchaseLines,
  seedBill,
  editedByPerson,
} from "./helpers/purchase-view";
import { and, asc, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  connectorSyncStates,
  documentFlags,
  inboxItems,
  INBOX_ITEM_STATUS,
  documents,
} from "@opentab/db/schema";
import { seedOrg, resolveWithShownAmounts } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// Reverse-charge purchase (14.1-14.4, 14.31): expense is the cost lines, the
// buyer-calculated VAT stays on the source row. Network calls are mocked.

const { dbHolder, m } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  m: {
    received: vi.fn(),
    transmitted: vi.fn(),
    loadMydataConfig: vi.fn(),
    fx: vi.fn(),
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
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
vi.mock("@/lib/fx", () => ({
  columnRate: (r: number) => r.toFixed(8),
  getFxRateWithFallback: m.fx,
}));
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/credentials",
  () => ({ loadMydataConfig: m.loadMydataConfig }),
);
vi.mock("@opentab/country-gr/mydata", async (orig) => {
  const actual = await orig<typeof import("@opentab/country-gr/mydata")>();
  return {
    ...actual,
    requestPage: (_t: unknown, c: unknown, op: string, q: unknown) =>
      op === "RequestTransmittedDocs"
        ? m.transmitted(c, op, q)
        : m.received(c, op, q),
  };
});

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { runMydataSync } = await import(`${base}/sync`);
const { MYDATA_CONNECTOR } = await import(`${base}/sync-state`);

const { normalizeDocumentNumber } = await import("@/lib/books");

const { readAmounts } = await import(`${base}/interpret`);

const production = {
  aadeUserId: "user1",
  subscriptionKey: "key",
  environment: "production",
};
const year = new Date().getUTCFullYear();

let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

const db = () => dbHolder.current;
const mark = (n: number) => `4000000000${String(n).padStart(5, "0")}`;
const TWO_LINES: InvoiceSpec["lines"] = [
  { net: "100.00", vat: "0.00", cat: "7" },
  { net: "100.00", vat: "24.00", cat: "1" },
];
const classify = (
  inv: ReturnType<typeof invoice>,
  line: number,
  category: string,
) => {
  inv.invoiceDetails[line]!.expensesClassification = [
    { classificationType: "X", classificationCategory: category },
  ] as never;
  return inv;
};
// A cost line, and a line that repeats its base with the VAT the buyer calculates.
const reconciled = (n: number, spec: InvoiceSpec = {}) =>
  classify(
    classify(
      invoice(mark(n), { type: "14.1", lines: TWO_LINES, ...spec }),
      0,
      "category2_1",
    ),
    1,
    "category2_95",
  );

const expenseRows = () => purchasesOf(db(), orgId);
const sourceRows = () =>
  db().select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
const flagRows = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
const itemsOf = (expenseId: string) => purchaseLines(db(), expenseId);
const failed = async () => {
  const [row] = await db()
    .select({ c: connectorSyncStates.lastCountsJson })
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, MYDATA_CONNECTOR.transmitted),
      ),
    );
  return (row?.c as { failed: unknown[] }).failed;
};
const sync = () => runMydataSync(orgId, { trigger: "schedule" });
const next = (...docs: ReturnType<typeof invoice>[]) =>
  m.transmitted.mockResolvedValueOnce(page(docs));

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `purchase-sync-${++slug}`);
  m.received.mockReset();
  m.received.mockResolvedValue(page([]));
  m.transmitted.mockReset();
  m.transmitted.mockResolvedValue(page([]));
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue(production);
  m.fx.mockReset();
  m.fx.mockResolvedValue({ rate: 1 });
});

const seedMine = (total: string) =>
  seedBill(db(), orgId, {
    contactName: "Supplier SA",
    contactVatNumber: "123456789",
    supplierInvoiceNumber: "A 0001",
    expenseDate: `${year}-03-10`,
    total,
    subtotal: total,
    taxAmount: "0.00",
    taxRate: "0.00",
  });

describe("AC-1: a reconciled reverse-charge purchase is read once", () => {
  it("14.1 makes one expense of 100 with tax 0 and keeps 224 and the 24 on the source row", async () => {
    next(reconciled(1));
    await sync();
    await sync();
    const [e, ...rest] = await expenseRows();
    expect(rest).toHaveLength(0);
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "100.00",
      "0.00",
      "100.00",
    ]);
    const items = await itemsOf(e.id);
    expect(items).toHaveLength(1);
    expect([items[0].netAmount, items[0].taxAmount]).toEqual([
      "100.00",
      "0.00",
    ]);
    const [row] = await sourceRows();
    expect(row).toMatchObject({
      documentId: e.id,
      amount: "100.00",
      sourceGrossAmount: "224.00",
      selfAssessedVat: "24.00",
      bookedVat: "0.00",
      reviewReason: null,
      currency: "EUR",
    });
    expect(row.rawPayloadJson).toMatchObject({
      invoiceSummary: { totalGrossValue: "224.00" },
    });
    expect(await flagRows()).toHaveLength(0);
  });
});

describe("AC-2: matching uses 100", () => {
  it("a manual expense of 100 from the same supplier is linked, not flagged", async () => {
    const mine = await seedMine("100.00");
    next(reconciled(1));
    await sync();
    const [row] = await sourceRows();
    expect(row.documentId).toBe(mine.id);
    expect(await flagRows()).toHaveLength(0);
    expect(await expenseRows()).toHaveLength(1);
  });

  it("a document-level taxesTotals fee sends a linkable record to review", async () => {
    const mine = await seedMine("100.00");
    const inv = reconciled(1);
    // The fixture emits no taxesTotals; the document fees are set on it.
    inv.taxesTotals = [{ taxType: "1", taxAmount: "5.00" }];
    next(inv);
    await sync();
    const [row] = await sourceRows();
    expect(row).toMatchObject({
      reviewReason: "extra_charges",
      documentId: null,
    });
    expect((await expenseRows()).map((e) => e.id)).toEqual([mine.id]);
  });
});

describe("AC-4: the credit note", () => {
  it("14.31 with the same pattern makes an expense of -100", async () => {
    next(reconciled(1, { type: "14.31" }));
    await sync();
    const [e] = await expenseRows();
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "-100.00",
      "0.00",
      "-100.00",
    ]);
    const [row] = await sourceRows();
    expect(row).toMatchObject({
      kind: "supplier_credit",
      amount: "100.00",
      sourceGrossAmount: "224.00",
      selfAssessedVat: "24.00",
    });
  });
});

describe("AC-5: a USD record", () => {
  it("keeps USD: 100 USD, self-assessed VAT in USD, at the looked-up rate", async () => {
    // A rate far from 1: a draft that skipped the lookup or fell back to
    // parity would persist "1.000000" instead.
    m.fx.mockResolvedValue({ rate: 1.0842 });
    const inv = reconciled(1, { currency: "USD" });
    // The record prints its own rate; sync must keep the looked-up one and
    // the payload must retain the printed text.
    (inv.invoiceHeader as { exchangeRate?: string }).exchangeRate = "0.900000";
    next(inv);
    await sync();
    const [e] = await expenseRows();
    expect(e).toMatchObject({
      currencyCode: "USD",
      total: "100.00",
      exchangeRate: "1.08420000",
    });
    // The lookup asked for the issue date, USD against the org's EUR default.
    expect(m.fx).toHaveBeenCalledWith(
      new Date(`${year}-03-10T00:00:00Z`),
      "USD",
      "EUR",
    );
    const [row] = await sourceRows();
    expect(row).toMatchObject({
      currency: "USD",
      amount: "100.00",
      selfAssessedVat: "24.00",
    });
    expect(row.rawPayloadJson).toMatchObject({
      invoiceHeader: { exchangeRate: "0.900000" },
    });
  });
});

describe("AC-3: other records are unchanged", () => {
  it("zero-VAT 14.1 is an expense of 100 with no self-assessed VAT", async () => {
    next(
      invoice(mark(1), {
        type: "14.1",
        lines: [{ net: "100.00", vat: "0.00", cat: "7" }],
      }),
    );
    await sync();
    const [e] = await expenseRows();
    expect([e.total, e.taxAmount]).toEqual(["100.00", "0.00"]);
    const [row] = await sourceRows();
    expect(row).toMatchObject({
      amount: "100.00",
      sourceGrossAmount: "100.00",
      selfAssessedVat: null,
      reviewReason: null,
    });
  });

  it("an ordinary 13.1 books its VAT and fills only the printed gross", async () => {
    next(
      invoice(mark(1), {
        type: "13.1",
        lines: [{ net: "100.00", vat: "24.00" }],
      }),
    );
    await sync();
    const [e] = await expenseRows();
    expect([e.total, e.taxAmount]).toEqual(["124.00", "24.00"]);
    const [row] = await sourceRows();
    expect(row).toMatchObject({
      amount: "124.00",
      sourceGrossAmount: "124.00",
      selfAssessedVat: null,
      bookedVat: "24.00",
      reviewReason: null,
    });
  });

  it("a record that does not reconcile keeps its reason, never links, and books nothing", async () => {
    await seedMine("124.00");
    next(
      invoice(mark(1), {
        type: "14.2",
        lines: [{ net: "100.00", vat: "24.00" }],
      }),
    );
    await sync();
    const [row] = await sourceRows();
    expect(row).toMatchObject({
      documentId: null,
      amount: "124.00",
      sourceGrossAmount: "124.00",
      bookedVat: null,
      reviewReason: "supplier_vat_charged",
    });
    expect(await expenseRows()).toHaveLength(1);
    expect((await flagRows()).map((f) => f.kind)).toEqual(["source_review"]);
  });
});

describe("the review gate in matching", () => {
  it("a row with a review reason is never linked, only reviewed", async () => {
    const mine = await seedMine("124.00");
    const [row] = await db()
      .insert(inboxItems)
      .values({
        direction: "purchase",
        orgId,
        kind: "bill",
        source: "mydata_transmitted",
        externalRef: mark(1),
        counterpartyName: "Supplier SA",
        counterpartyTaxId: "123456789",
        documentNumber: "A 0001",
        documentNumberNormalized: normalizeDocumentNumber("A 0001"),
        amount: "124.00",
        currency: "EUR",
        issueDate: `${year}-03-10`,
        reviewReason: "base_differs",
        rawPayloadJson: invoice(mark(1), { type: "14.2" }),
        fetchedAt: new Date(),
      })
      .returning();
    const { reconcileDocument } = await import("@/lib/inbox");
    const { identityOfRow } = await import("@/lib/inbox/identity");
    const withReason = await reconcileDocument(
      dbHolder.current,
      orgId,
      identityOfRow(row),
    );
    expect(withReason.kind).toBe("review");
    expect(withReason).toMatchObject({
      reason: "needs_person",
      candidates: [{ type: "expense", id: mine.id }],
    });
    await db()
      .update(inboxItems)
      .set({ reviewReason: null })
      .where(eq(inboxItems.id, row.id));
    const [cleared] = await db()
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, row.id));
    expect(
      (await reconcileDocument(dbHolder.current, orgId, identityOfRow(cleared)))
        .kind,
    ).toBe("link");
  });
});

/** A typed expense of 124 (100 + 24% VAT), same supplier and number as the record. */
const typed124 = () =>
  seedBill(db(), orgId, {
    contactName: "Supplier SA",
    contactVatNumber: "123456789",
    supplierInvoiceNumber: "A 0001",
    expenseDate: `${year}-03-10`,
  });

describe("a reconciled record in the other flows", () => {
  it("Create expense from the record reads 100 with tax 0", async () => {
    await seedMine("90.00");
    next(reconciled(1));
    await sync();
    const [flag] = await flagRows();
    const [row] = await sourceRows();
    const { createBillFromRecord } = await import("./helpers/inbox-writers");
    const result = await createBillFromRecord(orgId, row.id, {
      closeFlagId: flag.id,
    });
    expect(result.kind).toBe("created");
    const created = (await expenseRows()).find((e) => e.total === "100.00");
    expect(created).toBeDefined();
    expect([created!.subtotal, created!.taxAmount, created!.total]).toEqual([
      "100.00",
      "0.00",
      "100.00",
    ]);
    const items = await itemsOf(created!.id);
    expect([items[0].netAmount, items[0].taxAmount]).toEqual([
      "100.00",
      "0.00",
    ]);
  });
});

describe("a link needs the booked VAT to match", () => {
  const typedIncl24 = () =>
    seedBill(db(), orgId, {
      contactName: "Supplier SA",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "100.00",
      subtotal: "80.65",
      taxAmount: "19.35",
    });

  it("a typed 100 with 24% VAT inside is flagged against S1, never linked", async () => {
    await typedIncl24();
    next(reconciled(1));
    await sync();
    const [row] = await sourceRows();
    expect(row.documentId).toBeNull();
    expect((await flagRows()).map((f) => f.kind)).toEqual(["amount_mismatch"]);
    expect(await expenseRows()).toHaveLength(1);
  });

  it("S1 against a typed 100 with VAT 0 links", async () => {
    const mine = await seedMine("100.00");
    next(reconciled(1));
    await sync();
    expect((await sourceRows())[0].documentId).toBe(mine.id);
    expect(await flagRows()).toHaveLength(0);
  });

  it("a Greek 13.1 of 124 with 24 VAT links to a typed 124 with 24 VAT", async () => {
    const mine = await typed124();
    next(
      invoice(mark(1), {
        type: "13.1",
        lines: [{ net: "100.00", vat: "24.00" }],
      }),
    );
    await sync();
    expect((await sourceRows())[0].documentId).toBe(mine.id);
    expect(await flagRows()).toHaveLength(0);
  });
});

describe("an expense with no VAT stated yet takes the record's VAT", () => {
  it.each([
    ["13.1", "transmitted"],
    ["14.30", "transmitted"],
    ["16.1", "transmitted"],
    ["1.1", "received"],
  ] as const)(
    "an untouched 124 at 0%% links to a %s of 100 + 24 and gets the VAT (%s)",
    async (type, direction) => {
      const mine = await seedMine("124.00");
      const doc = invoice(mark(1), {
        type,
        lines: [{ net: "100.00", vat: "24.00" }],
      });
      if (direction === "received")
        m.received.mockResolvedValueOnce(page([doc]));
      else next(doc);
      await sync();
      expect((await sourceRows())[0].documentId).toBe(mine.id);
      expect(await flagRows()).toHaveLength(0);
      expect((await expenseRows())[0].taxAmount).toBe("24.00");
    },
  );

  it("an edited 124 at 0% is flagged with the VAT, not linked with no VAT", async () => {
    const mine = await seedMine("124.00");
    await editedByPerson(db(), orgId, mine.id);
    next(
      invoice(mark(1), {
        type: "13.1",
        lines: [{ net: "100.00", vat: "24.00" }],
      }),
    );
    await sync();
    expect((await sourceRows())[0].documentId).toBeNull();
    expect((await expenseRows())[0].taxAmount).toBe("0.00");
    const [flag] = await flagRows();
    expect(flag.detailJson).toMatchObject({
      documentVat: "24.00",
      canonicalVat: "0.00",
    });
  });

  it("a 124 at 0% with the no-VAT confirmation is flagged, not linked", async () => {
    const mine = await seedMine("124.00");
    await db().insert(documentFlags).values({
      orgId,
      documentId: mine.id,
      kind: "vat_zero_confirmed",
      status: "resolved",
    });
    next(
      invoice(mark(1), {
        type: "13.1",
        lines: [{ net: "100.00", vat: "24.00" }],
      }),
    );
    await sync();
    expect((await sourceRows())[0].documentId).toBeNull();
    expect((await flagRows()).map((f) => f.kind)).toContain("amount_mismatch");
  });
});

describe("a received document books the VAT it states", () => {
  const received = () =>
    m.received.mockResolvedValueOnce(
      page([
        invoice(mark(1), {
          type: "1.1",
          lines: [{ net: "100.00", vat: "24.00" }],
        }),
      ]),
    );

  it("stores the summary VAT as booked_vat", async () => {
    received();
    await sync();
    expect((await sourceRows())[0].bookedVat).toBe("24.00");
  });

  it("a typed 124 with a different VAT is flagged, never linked silently", async () => {
    const mine = await seedBill(db(), orgId, {
      contactName: "Supplier SA",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      subtotal: "103.33",
      taxAmount: "20.67",
    });
    received();
    await sync();
    expect((await sourceRows())[0].documentId).toBeNull();
    const [flag] = await flagRows();
    expect(flag).toMatchObject({
      kind: "amount_mismatch",
      documentId: mine.id,
    });
    expect(flag.detailJson).toMatchObject({
      documentAmount: "124.00",
      canonicalAmount: "124.00",
      documentVat: "24.00",
      canonicalVat: "20.67",
    });
  });

  it("a typed 124 with the same VAT links", async () => {
    const mine = await typed124();
    received();
    await sync();
    expect((await sourceRows())[0].documentId).toBe(mine.id);
  });
});

describe("Use myDATA values on a reconciled reverse-charge record", () => {
  const useSource = async (flagId: string) => {
    const { resolveFlag } = await import("./helpers/inbox-writers");
    const { fillMissingVat } =
      await import("../lib/country/providers/gr/integrations/mydata/inbound/fill-vat");
    return resolveWithShownAmounts(db(), orgId, flagId, fillMissingVat);
  };

  it("replaces a typed 100 with 19.35 VAT by the record's 100 with no VAT", async () => {
    const mine = await seedBill(db(), orgId, {
      contactName: "Supplier SA",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "100.00",
      subtotal: "80.65",
      taxAmount: "19.35",
    });
    next(reconciled(1));
    await sync();
    const [flag] = await flagRows();
    expect(flag.detailJson).toMatchObject({
      documentVat: "0.00",
      canonicalVat: "19.35",
    });
    expect(await useSource(flag.id)).toEqual({ kind: "resolved" });
    const [after] = await expenseRows();
    expect([after.id, after.total, after.subtotal, after.taxAmount]).toEqual([
      mine.id,
      "100.00",
      "100.00",
      "0.00",
    ]);
    expect((await sourceRows())[0].documentId).toBe(mine.id);
  });

  it("a typed 124 with 24 VAT becomes 100 with none, and is not listed as missing VAT", async () => {
    const mine = await typed124();
    next(reconciled(1));
    await sync();
    const [flag] = await flagRows();
    expect(await useSource(flag.id)).toEqual({ kind: "resolved" });
    const [e] = await expenseRows();
    expect([e.id, e.total, e.taxAmount]).toEqual([mine.id, "100.00", "0.00"]);
    expect((await itemsOf(e.id)).map((i) => i.taxRate)).toEqual(["0.00"]);

    const { listExceptions } = await import("@/lib/inbox");
    const { confirmNoVat } = await import("./helpers/inbox-writers");
    const kinds = (await listExceptions(orgId)).map((x) => x.kind);
    expect(kinds).not.toContain("expense_missing_vat");
    expect(await confirmNoVat(orgId, mine.id)).toEqual({
      kind: "unsupported",
    });
  });

  it("a reverse-charge credit note (14.31) becomes minus 100 with no VAT", async () => {
    next(reconciled(1, { type: "14.31" }));
    await sync();
    // The sync built its own expense; drop it so the record is unlinked.
    const [built] = await expenseRows();
    await db()
      .update(inboxItems)
      .set({ status: INBOX_ITEM_STATUS.UNMATCHED, documentId: null })
      .where(eq(inboxItems.orgId, orgId));
    await db().delete(documents).where(eq(documents.id, built.id));
    const [row] = await sourceRows();
    expect(row.documentId).toBeNull();
    const mine = await seedBill(db(), orgId, {
      contactName: "Supplier SA",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "-124.00",
      subtotal: "-100.00",
      taxAmount: "-24.00",
    });
    const [flag] = await db()
      .insert(documentFlags)
      .values({
        orgId,
        kind: "amount_mismatch",
        documentId: mine.id,
        detailJson: { reason: "values_differ" },
        inboxItemId: row.id,
      })
      .returning();

    expect(await useSource(flag.id)).toEqual({ kind: "resolved" });
    const [after] = await expenseRows();
    expect([after.id, after.total, after.subtotal, after.taxAmount]).toEqual([
      mine.id,
      "-100.00",
      "-100.00",
      "0.00",
    ]);
    expect(
      (await purchaseLines(db(), mine.id)).map((i) => [i.netAmount, i.taxRate]),
    ).toEqual([["100.00", "0.00"]]);
  });
});

describe("source_gross_amount is the printed gross for every direction", () => {
  it("a received document keeps its gross apart from the amount with withholding", async () => {
    m.received.mockResolvedValueOnce(
      page([
        invoice(mark(1), {
          type: "1.1",
          summary: { totalWithheldAmount: "10.00" },
        }),
      ]),
    );
    await sync();
    const [row] = await sourceRows();
    expect(row).toMatchObject({
      source: "mydata_received",
      amount: "134.00",
      sourceGrossAmount: "124.00",
    });
  });

  it("an issued sale keeps its gross", async () => {
    next(
      invoice(mark(1), {
        type: "1.1",
        summary: { totalWithheldAmount: "10.00" },
      }),
    );
    await sync();
    const [row] = await sourceRows();
    expect(row).toMatchObject({
      source: "mydata_transmitted",
      amount: "134.00",
      sourceGrossAmount: "124.00",
    });
  });
});

describe("stored amounts keep two decimals, the payload keeps the source text", () => {
  // An AADE amount may carry one fraction digit ("124.5"): every stored column
  // is padded to the two-decimal format, the raw payload keeps what was printed.
  it("a transmitted 13.1 of 124.5 stores 124.50 and 24.50", () => {
    const inv = invoice(mark(1), {
      type: "13.1",
      lines: [{ net: "100", vat: "24.5" }],
      net: "100",
      vat: "24.5",
      gross: "124.5",
    });
    const { amount, sourceGrossAmount, bookedVat } = readAmounts(
      inv,
      "transmitted",
    );
    expect([amount, sourceGrossAmount, bookedVat]).toEqual([
      "124.50",
      "124.50",
      "24.50",
    ]);
    expect(inv.invoiceSummary.totalGrossValue).toBe("124.5");
    expect(inv.invoiceSummary.totalVatAmount).toBe("24.5");
  });

  it("a received 1.1 of 124.5 stores the same two-decimal values", () => {
    const inv = invoice(mark(1), {
      type: "1.1",
      lines: [{ net: "100", vat: "24.5" }],
      net: "100",
      vat: "24.5",
      gross: "124.5",
    });
    const { sourceGrossAmount, bookedVat } = readAmounts(inv, "received");
    expect([sourceGrossAmount, bookedVat]).toEqual(["124.50", "24.50"]);
    expect(inv.invoiceSummary.totalGrossValue).toBe("124.5");
  });
});

describe("regression: leading zeros in printed amounts survive ingestion", () => {
  // Schema caps amounts at 10 integer digits, so leading zeros are
  // canonicalised before storing; the raw payload keeps the printed text.
  it("an 11-digit printed gross stores 224.00 and keeps the text", async () => {
    next(reconciled(1, { gross: "00000000224.00" }));
    await sync();
    expect(await failed()).toEqual([]);
    const [e] = await expenseRows();
    expect(e.total).toBe("100.00");
    const [row] = await sourceRows();
    expect(row).toMatchObject({ sourceGrossAmount: "224.00" });
    expect(row.rawPayloadJson).toMatchObject({
      invoiceSummary: { totalGrossValue: "00000000224.00" },
    });
  });

  it("an 11-digit printed booked VAT stores 24.00 and keeps the text", async () => {
    next(
      invoice(mark(1), {
        type: "13.1",
        lines: [{ net: "100.00", vat: "24.00" }],
        vat: "00000000024.00",
      }),
    );
    await sync();
    expect(await failed()).toEqual([]);
    const [e] = await expenseRows();
    expect([e.total, e.taxAmount]).toEqual(["124.00", "24.00"]);
    const [row] = await sourceRows();
    expect(row).toMatchObject({ bookedVat: "24.00" });
    expect(row.rawPayloadJson).toMatchObject({
      invoiceSummary: { totalVatAmount: "00000000024.00" },
    });
  });
});
