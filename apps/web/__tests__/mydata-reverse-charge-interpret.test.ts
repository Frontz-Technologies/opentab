import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  activities,
  connectorSyncStates,
  documentFlags,
  expenseItems,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// A reverse-charge purchase (14.1-14.4, 14.31) whose lines reconcile is read
// once: the expense is the cost lines, the VAT the buyer calculates is kept on
// the source row. No test here calls the tax authority: the only network
// function is replaced.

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
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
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
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/credentials",
  () => ({ loadMydataConfig: m.loadMydataConfig }),
);
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/request-docs",
  async (orig) => {
    const actual =
      await orig<
        typeof import("../lib/country/providers/gr/integrations/mydata/inbound/request-docs")
      >();
    return {
      ...actual,
      requestPage: (c: unknown, op: string, q: unknown) =>
        op === "RequestTransmittedDocs"
          ? m.transmitted(c, op, q)
          : m.received(c, op, q),
    };
  },
);

const base = "../lib/country/providers/gr/integrations/mydata/inbound";
const { runMydataSync } = await import(`${base}/sync`);
const { MYDATA_CONNECTOR } = await import(`${base}/sync-state`);

const { normalizeDocumentNumber } =
  await import("@/lib/documents/normalize-number");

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

const expenseRows = () =>
  db().select().from(expenses).where(eq(expenses.orgId, orgId));
const sourceRows = () =>
  db().select().from(inboundDocuments).where(eq(inboundDocuments.orgId, orgId));
const activityRows = () =>
  db().select().from(activities).where(eq(activities.orgId, orgId));
const flagRows = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
const itemsOf = (expenseId: string) =>
  db()
    .select()
    .from(expenseItems)
    .where(eq(expenseItems.expenseId, expenseId))
    .orderBy(asc(expenseItems.sortOrder));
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
});

const seedMine = (total: string) =>
  seedExpense(db(), orgId, {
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
    expect([items[0].unitPrice, items[0].taxAmount]).toEqual([
      "100.00",
      "0.00",
    ]);
    const [row] = await sourceRows();
    expect(row).toMatchObject({
      matchedExpenseId: e.id,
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
    expect(row.matchedExpenseId).toBe(mine.id);
    expect(await flagRows()).toHaveLength(0);
    expect(await expenseRows()).toHaveLength(1);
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
      kind: "credit_note",
      amount: "100.00",
      sourceGrossAmount: "224.00",
      selfAssessedVat: "24.00",
    });
  });
});

describe("AC-5: a USD record", () => {
  it("keeps USD: 100 USD, self-assessed VAT in USD", async () => {
    next(reconciled(1, { currency: "USD" }));
    await sync();
    const [e] = await expenseRows();
    expect(e).toMatchObject({ currencyCode: "USD", total: "100.00" });
    const [row] = await sourceRows();
    expect(row).toMatchObject({
      currency: "USD",
      amount: "100.00",
      selfAssessedVat: "24.00",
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
      matchedExpenseId: null,
      amount: "124.00",
      sourceGrossAmount: "124.00",
      bookedVat: null,
      reviewReason: "supplier_vat_charged",
    });
    expect(await expenseRows()).toHaveLength(1);
    expect((await flagRows()).map((f) => f.kind)).toEqual(["amount_mismatch"]);
  });
});

describe("the review gate in matching", () => {
  it("findCanonicalMatch never returns a link for a row with a review reason", async () => {
    const mine = await seedMine("124.00");
    const [row] = await db()
      .insert(inboundDocuments)
      .values({
        orgId,
        countryCode: "GR",
        kind: "invoice",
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
    const { findCanonicalMatch } = await import("@/lib/documents");
    const withReason = await findCanonicalMatch(orgId, row.id);
    expect(withReason.kind).not.toBe("linked");
    expect(withReason).toMatchObject({
      target: { type: "expense", id: mine.id },
    });
    await db()
      .update(inboundDocuments)
      .set({ reviewReason: null })
      .where(eq(inboundDocuments.id, row.id));
    expect((await findCanonicalMatch(orgId, row.id)).kind).toBe("linked");
  });
});

const inputVat = async () => {
  const { getVatPosition } = await import("@/lib/reports/vat");
  const position = await getVatPosition(
    orgId,
    new Date(Date.UTC(year, 2, 1)),
    new Date(Date.UTC(year, 2, 31, 23, 59, 59)),
  );
  return position.totalInput;
};

/** A typed expense of 124 (100 + 24% VAT), same supplier and number as the record. */
const typed124 = () =>
  seedExpense(db(), orgId, {
    contactName: "Supplier SA",
    contactVatNumber: "123456789",
    supplierInvoiceNumber: "A 0001",
    expenseDate: `${year}-03-10`,
  });

const useSource = async () => {
  const [flag] = await flagRows();
  const { resolveFlag } = await import("@/lib/documents");
  const { fillMissingVat, recordLines } = await import(`${base}/fill-vat`);
  return resolveFlag(orgId, flag.id, "use_source", null, fillMissingVat);
};

describe("a reconciled record in the other flows", () => {
  it("Use myDATA values gives 100 with tax 0 and no input VAT, like the built expense", async () => {
    const mine = await typed124();
    next(reconciled(1));
    await sync();
    expect((await flagRows()).map((f) => f.kind)).toEqual(["amount_mismatch"]);
    expect(await inputVat()).toBe(24);

    expect(await useSource()).toMatchObject({ kind: "resolved" });
    const [e] = await expenseRows();
    expect(e.id).toBe(mine.id);
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "100.00",
      "0.00",
      "100.00",
    ]);
    const items = await itemsOf(e.id);
    expect(items).toHaveLength(1);
    expect([items[0].unitPrice, items[0].taxRate, items[0].taxAmount]).toEqual([
      "100.00",
      "0.00",
      "0.00",
    ]);
    expect(await inputVat()).toBe(0);
  });

  it("Use myDATA values on a foreign 13.1 moves the VAT into the cost", async () => {
    await seedExpense(db(), orgId, {
      contactName: "Supplier SA",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "130.00",
      subtotal: "130.00",
    });
    next(
      invoice(mark(1), {
        type: "13.1",
        issuerCountry: "DE",
        lines: [{ net: "100.00", vat: "24.00" }],
      }),
    );
    await sync();
    expect(await useSource()).toMatchObject({ kind: "resolved" });
    const [e] = await expenseRows();
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "124.00",
      "0.00",
      "124.00",
    ]);
    const items = await itemsOf(e.id);
    expect(items).toHaveLength(1);
    expect([items[0].unitPrice, items[0].taxRate]).toEqual(["124.00", "0.00"]);
    expect(await inputVat()).toBe(0);
  });

  it("Create expense from the record reads 100 with tax 0", async () => {
    await seedMine("90.00");
    next(reconciled(1));
    await sync();
    const [flag] = await flagRows();
    const [row] = await sourceRows();
    const { createExpenseFromSourceRecord } = await import("@/lib/documents");
    const result = await createExpenseFromSourceRecord(orgId, row.id, {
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
    expect([items[0].unitPrice, items[0].taxAmount]).toEqual([
      "100.00",
      "0.00",
    ]);
  });
});

describe("Use myDATA values never keeps scaled VAT", () => {
  const typed130 = () =>
    seedExpense(db(), orgId, {
      contactName: "Supplier SA",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "130.00",
      subtotal: "104.84",
      taxAmount: "25.16",
    });

  it("a foreign 13.1 with a deduction is unsupported, never scaled VAT", async () => {
    await typed130();
    next(
      invoice(mark(1), {
        type: "13.1",
        issuerCountry: "DE",
        lines: [{ net: "100.00", vat: "24.00" }],
        gross: "119.00",
        summary: { totalDeductionsAmount: "5.00" },
      }),
    );
    await sync();
    expect(await useSource()).toEqual({ kind: "unsupported" });
    const [e] = await expenseRows();
    expect([e.taxAmount, e.total]).toEqual(["25.16", "130.00"]);
  });

  it("a 13.1 whose lines do not add up is unsupported and changes nothing", async () => {
    await typed130();
    next(
      invoice(mark(1), {
        type: "13.1",
        issuerCountry: "DE",
        lines: [{ net: "100.00", vat: "24.00" }],
        net: "90.00",
      }),
    );
    await sync();
    expect(await useSource()).toEqual({ kind: "unsupported" });
    const [e] = await expenseRows();
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "104.84",
      "25.16",
      "130.00",
    ]);
    expect((await flagRows())[0].status).toBe("open");
  });

  it("a 14.31 credit note ends negative with tax 0", async () => {
    const mine = await seedExpense(db(), orgId, {
      contactName: "Supplier SA",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "-130.00",
      subtotal: "-104.84",
      taxAmount: "-25.16",
    });
    next(reconciled(1, { type: "14.31" }));
    await sync();
    const [row] = await sourceRows();
    const { raiseAmountMismatch } = await import("@/lib/documents");
    await db().transaction((tx) =>
      raiseAmountMismatch(tx as never, orgId, {
        expenseId: mine.id,
        inboundDocumentId: row.id,
        documentAmount: "-100.00",
        canonicalAmount: "-130.00",
      }),
    );
    expect(await useSource()).toMatchObject({ kind: "resolved" });
    const [e] = await expenseRows();
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "-100.00",
      "0.00",
      "-100.00",
    ]);
    const items = await itemsOf(e.id);
    expect(items).toHaveLength(1);
    expect([
      items[0].unitPrice,
      items[0].taxAmount,
      items[0].lineTotal,
    ]).toEqual(["-100.00", "0.00", "-100.00"]);
  });
});

describe("a link needs the booked VAT to match", () => {
  const typedIncl24 = () =>
    seedExpense(db(), orgId, {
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
    expect(row.matchedExpenseId).toBeNull();
    expect((await flagRows()).map((f) => f.kind)).toEqual(["amount_mismatch"]);
    expect(await expenseRows()).toHaveLength(1);
  });

  it("S1 against a typed 100 with VAT 0 links", async () => {
    const mine = await seedMine("100.00");
    next(reconciled(1));
    await sync();
    expect((await sourceRows())[0].matchedExpenseId).toBe(mine.id);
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
    expect((await sourceRows())[0].matchedExpenseId).toBe(mine.id);
    expect(await flagRows()).toHaveLength(0);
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

describe("the card offers Use myDATA values only where the server accepts it", () => {
  const offered = async () => {
    const { listExceptions, describeExceptions } =
      await import("@/lib/documents");
    const rows = await describeExceptions(orgId, await listExceptions(orgId));
    return rows
      .filter((r) => r.flagKind === "amount_mismatch")
      .map((r) => r.sourceChange);
  };

  it("is offered for a reconciled 14.1, with what it changes, and the action then succeeds", async () => {
    await seedMine("90.00");
    next(reconciled(1));
    await sync();
    expect(await offered()).toEqual([
      {
        expenseTotal: "90.00",
        expenseVat: "0.00",
        recordTotal: "100.00",
        recordVat: "0.00",
      },
    ]);
    expect(await useSource()).toMatchObject({ kind: "resolved" });
  });

  it("is hidden for a received 1.1 whose lines (124) differ from its amount (119)", async () => {
    await seedExpense(db(), orgId, {
      contactName: "Supplier SA",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "130.00",
      subtotal: "104.84",
      taxAmount: "25.16",
    });
    m.received.mockResolvedValueOnce(
      page([
        invoice(mark(1), {
          type: "1.1",
          lines: [{ net: "100.00", vat: "24.00" }],
          gross: "119.00",
          summary: { totalDeductionsAmount: "5.00" },
        }),
      ]),
    );
    await sync();
    expect(await offered()).toEqual([null]);
    expect(await useSource()).toEqual({ kind: "unsupported" });
    expect(await activityRows()).toHaveLength(0);
  });
});

describe("Use myDATA values leaves a trace and sums in cents", () => {
  it("writes one audit row with the old lines, the old amounts and the record's id", async () => {
    const mine = await seedMine("90.00");
    next(reconciled(1));
    await sync();
    expect(await useSource()).toMatchObject({ kind: "resolved" });
    const [doc] = await sourceRows();
    const rows = await activityRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entityType: "expense",
      entityId: mine.id,
      type: "expense.lines_replaced",
    });
    expect(rows[0].payload).toEqual({
      inboundDocumentId: doc.id,
      oldSubtotal: "90.00",
      oldVat: "0.00",
      oldTotal: "90.00",
      oldUsesInclusiveTax: false,
      oldLines: [
        {
          name: "Item",
          description: null,
          quantity: "1.0000",
          unitPrice: "100.00",
          taxRate: "0.00",
          taxAmount: "24.00",
          lineTotal: "124.00",
        },
      ],
    });
  });

  it("rounds a half cent up where binary floats round it down", async () => {
    const mine = await seedMine("1.00");
    const { replaceExpenseLines } = await import("@/lib/expenses");
    // 1.005 x 1.00 is exactly 1.005: 1.01. As a float it is 1.00499...
    const ok = await replaceExpenseLines(
      db() as unknown as Parameters<typeof replaceExpenseLines>[0],
      orgId,
      mine.id,
      [
        {
          name: "Fee",
          quantity: "1.005",
          unitPrice: "1.00",
          taxRate: "0",
          taxAmount: "0.00",
        },
      ],
      "1.01",
    );
    expect(ok).toBe(true);
    const [e] = await expenseRows();
    expect([e.subtotal, e.taxAmount]).toEqual(["1.01", "0.00"]);
  });
});

describe("after Use myDATA values on a reverse-charge record", () => {
  it("a 0% expense whose contact has no country is not listed as missing VAT, and cannot be confirmed", async () => {
    const mine = await typed124();
    next(reconciled(1));
    await sync();
    expect(await useSource()).toMatchObject({ kind: "resolved" });
    const [e] = await expenseRows();
    expect([e.id, e.taxAmount]).toEqual([mine.id, "0.00"]);

    const { listExceptions, confirmNoVat } = await import("@/lib/documents");
    const kinds = (await listExceptions(orgId)).map((x) => x.kind);
    expect(kinds).not.toContain("expense_missing_vat");
    expect(await confirmNoVat(orgId, mine.id)).toEqual({
      kind: "unsupported",
    });
  });

  it("a record that can no longer be linked stops the step: nothing changes and the flag stays open", async () => {
    const mine = await typed124();
    next(reconciled(1));
    await sync();
    await db()
      .update(inboundDocuments)
      .set({ status: INBOUND_DOCUMENT_STATUS.IGNORED });
    const before = await expenseRows();

    expect(await useSource()).toEqual({ kind: "not_found" });

    expect(await expenseRows()).toEqual(before);
    const items = await itemsOf(mine.id);
    expect(items.map((i) => i.taxRate)).toEqual(["24.00"]);
    expect(await activityRows()).toHaveLength(0);
    expect((await flagRows()).map((f) => f.status)).toEqual(["open"]);
  });
});
