import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { asc, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  expenseCategories,
  expenseGroups,
  expenseItems,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedOrg, resolveWithShownAmounts } from "./helpers/documents-fixtures";
import {
  invoice,
  page,
  type InvoiceSpec,
} from "./helpers/mydata-sync-fixtures";

// A synced supplier credit note (5.1, 5.2, 11.4) becomes an expense with
// negative amounts that lowers expenses and VAT to reclaim in its own month.
// No test here calls the tax authority: the only network function is replaced.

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
const { getExpenseTotal, getInputVat } = await import("../lib/reports/queries");
const { runUpdateExpense } =
  await import("../app/(app)/expenses/update-expense");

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
// 1,000.00 gross: 806.45 net and 193.55 VAT.
const THOUSAND: InvoiceSpec["lines"] = [{ net: "806.45", vat: "193.55" }];
const received = (n: number, spec: InvoiceSpec = {}) =>
  invoice(mark(n), { lines: THOUSAND, ...spec });
const credit = (n: number, spec: InvoiceSpec = {}) =>
  received(n, { type: "5.1", ...spec });

const expenseRows = () =>
  db().select().from(expenses).where(eq(expenses.orgId, orgId));
const sourceRows = () =>
  db().select().from(inboundDocuments).where(eq(inboundDocuments.orgId, orgId));
const flagRows = () =>
  db().select().from(documentFlags).where(eq(documentFlags.orgId, orgId));
const sync = () => runMydataSync(orgId, { trigger: "schedule" });
const next = (...docs: ReturnType<typeof invoice>[]) =>
  m.received.mockResolvedValueOnce(page(docs));
const range = (n: number) => ({
  start: new Date(Date.UTC(year, n - 1, 1)),
  end: new Date(Date.UTC(year, n, 0)),
});
const spent = async (n: number) =>
  (await getExpenseTotal(orgId, range(n).start, range(n).end, db())).total;
const reclaim = async (n: number) =>
  (await getInputVat(orgId, range(n).start, range(n).end, db())).reduce(
    (sum, r) => sum + r.vatAmount,
    0,
  );

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `credit-purchase-${++slug}`);
  m.received.mockReset();
  m.received.mockResolvedValue(page([]));
  m.transmitted.mockReset();
  m.transmitted.mockResolvedValue(page([]));
  m.loadMydataConfig.mockReset();
  m.loadMydataConfig.mockResolvedValue(production);
});

describe("AC-3: a supplier credit note lowers expenses and VAT to reclaim", () => {
  it("an invoice and a credit of 1,000 in the same month net to exactly 0", async () => {
    next(received(1), credit(2));
    await sync();
    expect(await expenseRows()).toHaveLength(2);
    expect(await spent(3)).toBe(0);
    expect(await reclaim(3)).toBe(0);
  });

  it("in different months each stays in its own month", async () => {
    next(received(1), credit(2, { date: `${year}-04-10` }));
    await sync();
    // The org does not reclaim VAT here, so expenses count gross.
    expect(await spent(4)).toBeCloseTo(-1000, 2);
    expect(await reclaim(4)).toBeCloseTo(-193.55, 2);
    expect(await spent(3)).toBeCloseTo(1000, 2);
    expect(await reclaim(3)).toBeCloseTo(193.55, 2);
  });

  it("stores minus the document's subtotal, VAT and total, on negative lines", async () => {
    next(credit(1));
    await sync();
    const [e] = await expenseRows();
    expect([e.subtotal, e.taxAmount, e.total]).toEqual([
      "-806.45",
      "-193.55",
      "-1000.00",
    ]);
    const lines = await db()
      .select()
      .from(expenseItems)
      .where(eq(expenseItems.expenseId, e.id))
      .orderBy(asc(expenseItems.sortOrder));
    expect(lines.map((l) => [l.unitPrice, l.taxAmount, l.lineTotal])).toEqual([
      ["-806.45", "-193.55", "-1000.00"],
    ]);
  });

  it("seen again in a later run, it is not made twice", async () => {
    next(credit(1));
    await sync();
    next(credit(1));
    await sync();
    expect(await expenseRows()).toHaveLength(1);
    expect(await sourceRows()).toHaveLength(1);
  });

  it("is never linked to a positive expense of the same supplier and total", async () => {
    next(received(1, { aa: "0007" }), credit(2, { aa: "0007" }));
    await sync();
    const rows = await expenseRows();
    expect(rows.map((r) => r.total).sort()).toEqual(["-1000.00", "1000.00"]);
    expect(await flagRows()).toHaveLength(0);
  });

  it("leaves types 13.31 and 14.31 unmatched for the user", async () => {
    next(credit(1, { type: "13.31" }), credit(2, { type: "14.31" }));
    await sync();
    expect(await expenseRows()).toHaveLength(0);
    expect(
      (await sourceRows()).every(
        (r) => r.status === INBOUND_DOCUMENT_STATUS.UNMATCHED,
      ),
    ).toBe(true);
  });

  it("a supplier invoice that arrives after the credit note is still built", async () => {
    next(credit(1, { aa: "0007" }), received(2, { aa: "0007" }));
    await sync();
    const rows = await expenseRows();
    expect(rows.map((r) => r.total).sort()).toEqual(["-1000.00", "1000.00"]);
    expect(await flagRows()).toHaveLength(0);
  });

  it("a mismatch flag on a credit note stores the document amount unsigned", async () => {
    next(credit(1, { summary: { totalDeductionsAmount: "10.00" } }));
    await sync();
    const flags = await flagRows();
    expect(flags).toHaveLength(1);
    expect(flags[0].kind).toBe("amount_mismatch");
    expect(
      (flags[0].detailJson as { documentAmount: string }).documentAmount,
    ).not.toMatch(/^-/);
  });

  it("use myDATA values on that flag keeps the credit negative", async () => {
    next(credit(1, { summary: { totalDeductionsAmount: "10.00" } }));
    await sync();
    const [flag] = await flagRows();
    const [typed] = await expenseRows();
    await db()
      .update(expenses)
      .set({ total: "-1010.00", subtotal: "-815.00", taxAmount: "-195.00" })
      .where(eq(expenses.id, typed.id));
    expect((await expenseRows())[0].total).toBe("-1010.00");
    const { resolveFlag } = await import("@/lib/documents");
    const { fillMissingVat } = await import(`${base}/fill-vat`);
    expect(
      await resolveWithShownAmounts(db(), orgId, flag.id, fillMissingVat),
    ).toEqual({ kind: "resolved" });
    const [e] = await expenseRows();
    expect([e.total, e.taxAmount]).toEqual(["-1000.00", "-193.55"]);
    expect((await flagRows())[0].status).not.toBe(flag.status);
  });

  it("a total that does not add up stays for the user", async () => {
    next(credit(1, { net: "700.00" }));
    await sync();
    expect(await expenseRows()).toHaveLength(0);
    expect((await sourceRows())[0].status).toBe(
      INBOUND_DOCUMENT_STATUS.UNMATCHED,
    );
  });
});

describe("AC-4: a later cancellation of a supplier credit note", () => {
  const cancelEvent = (n: number) => ({
    invoiceMark: mark(n),
    cancellationMark: mark(n + 500),
    cancellationDate: `${year}-04-01`,
  });

  it("flags the expense and leaves its amounts, as for a supplier invoice", async () => {
    next(credit(1));
    await sync();
    m.received.mockResolvedValueOnce(
      page([], { cancelledInvoices: [cancelEvent(1)] }),
    );
    await sync();
    const flags = await flagRows();
    expect(flags).toHaveLength(1);
    expect(flags[0].kind).toBe("cancelled_in_source");
    expect(flags[0].expenseId).toBe((await expenseRows())[0].id);
    expect((await expenseRows())[0].total).toBe("-1000.00");
  });

  it("one cancelled on arrival is not built", async () => {
    next(credit(1, { cancelledByMark: mark(501) }));
    await sync();
    expect(await expenseRows()).toHaveLength(0);
    expect((await sourceRows())[0]).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: "cancelled_in_source",
    });
  });
});

describe("editing a supplier credit note expense", () => {
  it("sets the category and keeps the locked amounts and lines", async () => {
    await db()
      .insert(expenseGroups)
      .values({ code: "other", nameEn: "Other" })
      .onConflictDoNothing();
    const [cat] = await db()
      .insert(expenseCategories)
      .values({ orgId, groupCode: "other", code: "CN-1", name: "One" })
      .returning();
    next(credit(1));
    await sync();
    const [e] = await expenseRows();
    const fd = new FormData();
    fd.set("categoryId", cat.id);
    fd.set("expenseDate", e.expenseDate);
    fd.set("currencyCode", "EUR");
    fd.set("usesInclusiveTax", "false");
    fd.set("items", "[]");
    const org = { id: orgId, defaultCurrency: "EUR" };
    // Sent lines are refused, not dropped without a word.
    const withLines = new FormData();
    fd.forEach((v, k) => withLines.set(k, v));
    withLines.set(
      "items",
      JSON.stringify([
        {
          sortOrder: 0,
          name: "Supplier SA",
          quantity: "1",
          unitPrice: "-806.45",
          taxRate: "24.00",
        },
      ]),
    );
    expect(await runUpdateExpense(org, e.id, withLines)).toMatchObject({
      success: false,
      error: { _: ["amountLocked"] },
    });
    const res = await runUpdateExpense(org, e.id, fd);
    expect(res).toEqual({ success: true });
    const [after] = await expenseRows();
    expect(after.categoryId).toBe(cat.id);
    expect(after.total).toBe("-1000.00");
    const lines = await db()
      .select()
      .from(expenseItems)
      .where(eq(expenseItems.expenseId, e.id));
    expect(lines.map((l) => l.unitPrice)).toEqual(["-806.45"]);
  });
});

describe("nothing is sent to the tax authority", () => {
  it("a run that builds supplier credit notes only reads", async () => {
    next(credit(1));
    await sync();
    expect(m.received.mock.calls.map((c) => c[1])).toEqual(["RequestDocs"]);
  });
});
