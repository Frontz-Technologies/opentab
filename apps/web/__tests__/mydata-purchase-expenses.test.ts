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
  connectorSyncStates,
  documentFlags,
  expenseItems,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import {
  seedExpense,
  seedOrg,
  resolveWithShownAmounts,
} from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// A transmitted record of a type the business registers as buyer (13.x,
// 14.1-14.4, 14.30, 16.1; 13.31 and 14.31 as credits) becomes an expense of
// its issuer, with VAT booked per type. No test here calls the tax authority:
// the only network function is replaced.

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
const { listDocuments, searchDocuments } = await import("@/lib/documents");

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
const NO_VAT: InvoiceSpec["lines"] = [{ net: "100.00", vat: "0.00", cat: "7" }];
const WITH_VAT: InvoiceSpec["lines"] = [{ net: "100.00", vat: "24.00" }];
// The issuer ("Supplier SA") is the supplier; the business is the counterpart.
const bought = (n: number, spec: InvoiceSpec = {}) =>
  invoice(mark(n), { type: "14.2", lines: NO_VAT, ...spec });

const expenseRows = () =>
  db().select().from(expenses).where(eq(expenses.orgId, orgId));
const sourceRows = () =>
  db().select().from(inboundDocuments).where(eq(inboundDocuments.orgId, orgId));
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

describe("AC-1: the issuer is the supplier", () => {
  it("14.2 becomes an expense of the issuer, and the stored row names the issuer", async () => {
    next(bought(1));
    await sync();
    const [e] = await expenseRows();
    expect(e).toMatchObject({
      contactName: "Supplier SA",
      total: "100.00",
      taxAmount: "0.00",
      source: "mydata",
    });
    const [row] = await sourceRows();
    expect(row).toMatchObject({
      counterpartyName: "Supplier SA",
      counterpartyTaxId: "123456789",
      matchedExpenseId: e.id,
    });
  });

  it("13.1 with an issuer that has no VAT number: name only, no contact", async () => {
    next(bought(1, { type: "13.1", issuerVat: "", lines: WITH_VAT }));
    await sync();
    const [e] = await expenseRows();
    expect(e.contactName).toBe("Supplier SA");
    expect(e.contactId).toBeNull();
    expect(await failed()).toEqual([]);
  });

  it("1.1 transmitted is still a sale: no expense", async () => {
    next(bought(1, { type: "1.1" }));
    await sync();
    expect(await expenseRows()).toHaveLength(0);
  });

  it("a same-supplier expense within 7 days raises a flag and nothing is drafted", async () => {
    await seedExpense(db(), orgId, {
      contactName: "Supplier SA",
      contactVatNumber: null,
      expenseDate: `${year}-03-12`,
      total: "55.00",
    });
    next(bought(1));
    await sync();
    expect(await expenseRows()).toHaveLength(1);
    expect((await flagRows()).map((f) => f.kind)).toEqual([
      "possible_duplicate",
    ]);
  });
});

describe("use the source total on a transmitted purchase", () => {
  it("sets the expense to the tax office record's lines and total", async () => {
    const mine = await seedExpense(db(), orgId, {
      contactName: "Supplier SA",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "90.00",
      subtotal: "90.00",
      taxAmount: "0.00",
      taxRate: "0.00",
    });
    next(bought(1));
    await sync();
    const [flag] = await flagRows();
    expect(flag).toMatchObject({ kind: "amount_mismatch", expenseId: mine.id });
    const { resolveFlag } = await import("@/lib/documents");
    const { fillMissingVat } = await import(`${base}/fill-vat`);
    expect(
      await resolveWithShownAmounts(db(), orgId, flag.id, fillMissingVat),
    ).toEqual({ kind: "resolved" });
    const [e] = await expenseRows();
    expect(e.total).toBe("100.00");
  });
});

describe("use the source total rebuilds the VAT of a purchase", () => {
  const mismatch = async (spec: InvoiceSpec) => {
    await seedExpense(db(), orgId, {
      contactName: "Supplier SA",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "120.00",
      subtotal: "120.00",
      taxAmount: "0.00",
      taxRate: "0.00",
    });
    next(bought(1, spec));
    await sync();
    const [flag] = await flagRows();
    // Not repaired yet: the stored row still names the business.
    await db()
      .update(inboundDocuments)
      .set({ counterpartyName: "Client SA" })
      .where(eq(inboundDocuments.orgId, orgId));
    const { resolveFlag } = await import("@/lib/documents");
    const { fillMissingVat } = await import(`${base}/fill-vat`);
    await resolveWithShownAmounts(db(), orgId, flag.id, fillMissingVat);
    return (await expenseRows())[0];
  };

  it("13.1 from a Greek issuer: net and input VAT", async () => {
    const e = await mismatch({ type: "13.1", lines: WITH_VAT });
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "100.00",
      "24.00",
      "124.00",
    ]);
    expect((await itemsOf(e.id)).map((i) => i.name)).toEqual(["Supplier SA"]);
  });

  it("13.1 from a foreign issuer: gross to cost, tax 0", async () => {
    const e = await mismatch({
      type: "13.1",
      lines: WITH_VAT,
      issuerCountry: "DE",
    });
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "124.00",
      "0.00",
      "124.00",
    ]);
  });
});

describe("a purchase that needs a person is never turned into amounts", () => {
  it("use the source total on a reverse-charge document with VAT is refused", async () => {
    const mine = await seedExpense(db(), orgId, {
      contactName: "Supplier SA",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "120.00",
      subtotal: "120.00",
      taxAmount: "0.00",
      taxRate: "0.00",
    });
    // A flag that points at the expense (an older one): the guard must hold.
    const [doc] = await db()
      .insert(inboundDocuments)
      .values({
        orgId,
        countryCode: "GR",
        kind: "invoice",
        source: "mydata_transmitted",
        externalRef: mark(1),
        counterpartyName: "Supplier SA",
        amount: "124.00",
        currency: "EUR",
        issueDate: `${year}-03-10`,
        reviewReason: "supplier_vat_charged",
        rawPayloadJson: invoice(mark(1), { type: "14.2", lines: WITH_VAT }),
        fetchedAt: new Date(),
      })
      .returning();
    const [flag] = await db()
      .insert(documentFlags)
      .values({
        orgId,
        kind: "amount_mismatch",
        expenseId: mine.id,
        inboundDocumentId: doc.id,
        detailJson: { documentAmount: "124.00", canonicalAmount: "120.00" },
      })
      .returning();
    const { resolveFlag } = await import("@/lib/documents");
    const { fillMissingVat } = await import(`${base}/fill-vat`);
    expect(
      await resolveWithShownAmounts(db(), orgId, flag.id, fillMissingVat),
    ).toEqual({ kind: "unsupported" });
    expect((await expenseRows())[0].total).toBe("120.00");
  });
});

describe("manual action and sync on a reverse-charge document with VAT", () => {
  it("Create expense refuses it with its own reason", async () => {
    const [row] = await db()
      .insert(inboundDocuments)
      .values({
        orgId,
        countryCode: "GR",
        kind: "invoice",
        source: "mydata_transmitted",
        externalRef: mark(1),
        counterpartyName: "Supplier SA",
        amount: "124.00",
        currency: "EUR",
        issueDate: `${year}-03-10`,
        reviewReason: "supplier_vat_charged",
        rawPayloadJson: invoice(mark(1), { type: "14.2", lines: WITH_VAT }),
        fetchedAt: new Date(),
      })
      .returning();
    const { createExpenseFromSourceRecord } = await import("@/lib/documents");
    expect(await createExpenseFromSourceRecord(orgId, row.id)).toEqual({
      kind: "unsupported",
      reason: "source_review",
    });
    expect(await expenseRows()).toHaveLength(0);
  });

  it("is not linked to an expense of the same supplier and total: flagged instead", async () => {
    const mine = await seedExpense(db(), orgId, {
      contactName: "Supplier SA",
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "A 0001",
      expenseDate: `${year}-03-10`,
      total: "124.00",
      subtotal: "124.00",
      taxAmount: "0.00",
      taxRate: "0.00",
    });
    next(bought(1, { lines: WITH_VAT }));
    await sync();
    const [row] = await sourceRows();
    expect(row.matchedExpenseId).toBeNull();
    const flags = await flagRows();
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      kind: "source_review",
      expenseId: mine.id,
    });
    expect((await expenseRows()).map((e) => e.id)).toEqual([mine.id]);
  });

  it("cancelled before it was first seen, it is ignored, not flagged", async () => {
    next(bought(1, { lines: WITH_VAT, cancelledByMark: mark(9) }));
    await sync();
    const [row] = await sourceRows();
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.IGNORED);
    expect(row.ignoreReason).toBe("cancelled_in_source");
    expect(await flagRows()).toHaveLength(0);
  });

  it("is flagged, not failed, even when its totals do not add up", async () => {
    next(bought(1, { lines: WITH_VAT, net: "50.00" }));
    for (let i = 0; i < 6; i++) await sync();
    expect(await failed()).toEqual([]);
    expect(await flagRows()).toHaveLength(1);
    expect(await expenseRows()).toHaveLength(0);
  });
});

describe("AC-6: a row that always fails is left in to do", () => {
  it("after five failed runs it is no longer tried, and stays unmatched", async () => {
    // Net does not match the lines: totals_mismatch on every try.
    next(bought(1, { net: "50.00" }));
    for (let i = 0; i < 5; i++) await sync();
    expect((await failed()).length).toBeGreaterThan(0);
    await sync();
    expect(await failed()).toEqual([]);
    expect(await expenseRows()).toHaveLength(0);
    const [row] = await sourceRows();
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
  });
});

describe("AC-4: VAT only where the law supports it", () => {
  it("14.2 without VAT: tax 0", async () => {
    next(bought(1));
    await sync();
    const [e] = await expenseRows();
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "100.00",
      "0.00",
      "100.00",
    ]);
  });

  it("14.2 carrying VAT is flagged once, not booked, not a failure", async () => {
    next(bought(1, { lines: WITH_VAT }));
    await sync();
    await sync();
    expect(await expenseRows()).toHaveLength(0);
    const flags = await flagRows();
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      kind: "source_review",
      expenseId: null,
    });
    expect(await failed()).toEqual([]);
    const [row] = await sourceRows();
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
  });

  it("13.1 from a Greek issuer books the input VAT", async () => {
    next(bought(1, { type: "13.1", lines: WITH_VAT }));
    await sync();
    const [e] = await expenseRows();
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "100.00",
      "24.00",
      "124.00",
    ]);
  });

  it("13.1 from a foreign issuer puts the gross to cost with tax 0", async () => {
    next(
      bought(1, {
        type: "13.1",
        lines: WITH_VAT,
        issuerCountry: "DE",
        issuerVat: "DE123456789",
      }),
    );
    await sync();
    const [e] = await expenseRows();
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "124.00",
      "0.00",
      "124.00",
    ]);
    const [item] = await itemsOf(e.id);
    expect([item.unitPrice, item.taxRate, item.taxAmount]).toEqual([
      "124.00",
      "0.00",
      "0.00",
    ]);
  });

  it("14.30 follows the 13.x rule", async () => {
    next(
      bought(1, { type: "14.30", lines: WITH_VAT, issuerCountry: "FR" }),
      bought(2, {
        type: "14.30",
        lines: WITH_VAT,
        issuerName: "Other Supplier SA",
        issuerVat: "111222333",
      }),
    );
    await sync();
    const taxes = (await expenseRows()).map((e) => e.taxAmount).sort();
    expect(taxes).toEqual(["0.00", "24.00"]);
  });

  it("16.1 keeps the VAT as sent and adds the stamp duty as an extra line", async () => {
    next(
      bought(1, {
        type: "16.1",
        lines: WITH_VAT,
        gross: "126.00",
        summary: { totalStampDutyAmount: "2.00" },
      }),
    );
    await sync();
    const [e] = await expenseRows();
    expect([e.taxAmount, e.total]).toEqual(["24.00", "126.00"]);
    expect(await itemsOf(e.id)).toHaveLength(2);
  });
});

describe("AC-2: a buyer credit note is a negative expense", () => {
  it("14.31 is negative and not matched to the positive 14.2", async () => {
    next(bought(1), bought(2, { type: "14.31", aa: "0002" }));
    await sync();
    expect((await expenseRows()).map((e) => e.total).sort()).toEqual([
      "-100.00",
      "100.00",
    ]);
    expect(await flagRows()).toHaveLength(0);
  });

  it("13.31 from a Greek issuer is negative with its VAT", async () => {
    next(bought(1, { type: "13.31", lines: WITH_VAT }));
    await sync();
    const [e] = await expenseRows();
    expect([e.taxAmount, e.total]).toEqual(["-24.00", "-124.00"]);
  });
});

describe("AC-6: stored rows are repaired", () => {
  const stored = (
    org: string,
    n: number,
    spec: InvoiceSpec,
    extra: Partial<typeof inboundDocuments.$inferInsert> = {},
  ) =>
    db()
      .insert(inboundDocuments)
      .values({
        orgId: org,
        countryCode: "GR",
        kind: "invoice",
        source: "mydata_transmitted",
        externalRef: mark(n),
        // Stored the old way: the business as counterparty.
        counterpartyTaxId: "987654321",
        counterpartyName: "Client SA",
        amount: "100.00",
        currency: "EUR",
        issueDate: `${year}-03-10`,
        documentNumber: `A ${n}`,
        rawPayloadJson: invoice(mark(n), spec),
        fetchedAt: new Date(),
        ...extra,
      })
      .returning();

  it("puts the issuer on every stored purchase row, drafts it, and leaves sales and other organisations alone", async () => {
    const other = await seedOrg(db(), `purchase-other-${slug}`);
    await stored(orgId, 1, { type: "14.2", lines: NO_VAT });
    const [ignored] = await stored(
      orgId,
      2,
      { type: "14.2", lines: NO_VAT },
      { status: INBOUND_DOCUMENT_STATUS.IGNORED, ignoreReason: "user_ignored" },
    );
    const [sale] = await stored(orgId, 3, { type: "1.1", lines: NO_VAT });
    const [foreign] = await stored(other, 4, { type: "14.2", lines: NO_VAT });

    await sync();

    const rows = await sourceRows();
    const byRef = (n: number) => rows.find((r) => r.externalRef === mark(n))!;
    expect(byRef(1)).toMatchObject({
      counterpartyName: "Supplier SA",
      counterpartyTaxId: "123456789",
    });
    expect(byRef(1).matchedExpenseId).not.toBeNull();
    expect((await expenseRows()).map((e) => e.contactName)).toEqual([
      "Supplier SA",
    ]);
    // Ignored by the user: not drafted, but it names the supplier now.
    expect(byRef(2)).toMatchObject({
      counterpartyName: "Supplier SA",
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      matchedExpenseId: null,
    });
    expect(byRef(3).counterpartyName).toBe("Client SA");
    const [other4] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, foreign.id));
    expect(other4.counterpartyName).toBe("Client SA");
    expect(other4.updatedAt).toEqual(foreign.updatedAt);
    expect(sale.id).toBeDefined();

    // Again: nothing is written for a row that is right.
    const before = byRef(2).updatedAt;
    await sync();
    const [again] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, ignored.id));
    expect(again.updatedAt).toEqual(before);
    expect(await expenseRows()).toHaveLength(1);
  });

  it("a stored row with VAT on a reverse-charge type shows the issuer in the list and search", async () => {
    await stored(orgId, 1, { type: "14.2", lines: WITH_VAT });
    await sync();
    const docs = await listDocuments(orgId);
    expect(docs.map((d) => d.counterparty)).toEqual(["Supplier SA"]);
    const found = await searchDocuments(orgId, { query: "Supplier" });
    expect(found.ok && found.documents).toHaveLength(1);
  });
});
