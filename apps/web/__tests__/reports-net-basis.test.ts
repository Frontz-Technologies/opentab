import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  creditNotes,
  expenses,
  INVOICE_STATUS as S,
  CREDIT_NOTE_STATUS as CN,
  CREDIT_NOTE_REASON,
} from "@opentab/db/schema";
import {
  getRevenue,
  getRevenueByClient,
  getRevenueByPeriod,
  getExpenseTotal,
  getExpensesByCategory,
  getExpensesByPeriod,
  getOutstanding,
} from "@/lib/reports/queries";
import { resolveReclaimsVat } from "@/lib/reports/vat-status";
import {
  seedNetBasisOrgs,
  ORG_A,
  ORG_B,
  APRIL_START,
  APRIL_END,
  EXPECTED,
  type SeedDb,
} from "./helpers/reports-net-basis-seed";

const cents = (n: number) => Math.round(n * 100);

describe("reports without VAT: worked example, VAT registered", () => {
  let db: SeedDb;
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    await seedNetBasisOrgs(db, { vatRegistered: true });
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("revenue is net of VAT and counts published invoices (AC-1, AC-2)", async () => {
    const rev = await getRevenue(ORG_A, APRIL_START, APRIL_END, db);
    expect(cents(rev.total)).toBe(cents(EXPECTED.revenue));
    expect(rev.count).toBe(EXPECTED.invoiceCount);
  });

  it("expenses, profit and margin (AC-1)", async () => {
    const [rev, exp] = await Promise.all([
      getRevenue(ORG_A, APRIL_START, APRIL_END, db),
      getExpenseTotal(ORG_A, APRIL_START, APRIL_END, db),
    ]);
    expect(cents(exp.total)).toBe(cents(EXPECTED.expensesNet));
    expect(exp.count).toBe(EXPECTED.expenseCount);
    const profit = rev.total - exp.total;
    expect(cents(profit)).toBe(cents(EXPECTED.profitVatRegistered));
    expect(Math.round((profit / rev.total) * 1000) / 10).toBe(
      EXPECTED.marginVatRegistered,
    );
  });

  it("by client, by period and by category add up to the totals (AC-1)", async () => {
    const [rev, byClient, byPeriod, exp, byCat, expByPeriod] =
      await Promise.all([
        getRevenue(ORG_A, APRIL_START, APRIL_END, db),
        getRevenueByClient(ORG_A, APRIL_START, APRIL_END, db),
        getRevenueByPeriod(ORG_A, APRIL_START, APRIL_END, "month", db),
        getExpenseTotal(ORG_A, APRIL_START, APRIL_END, db),
        getExpensesByCategory(ORG_A, APRIL_START, APRIL_END, db),
        getExpensesByPeriod(ORG_A, APRIL_START, APRIL_END, "month", db),
      ]);
    const sum = (rows: { total: number }[]) =>
      cents(rows.reduce((s, r) => s + r.total, 0));
    expect(sum(byClient)).toBe(cents(rev.total));
    expect(sum(byPeriod)).toBe(cents(rev.total));
    expect(sum(byCat)).toBe(cents(exp.total));
    expect(sum(expByPeriod)).toBe(cents(exp.total));
    // Client X: 1000 + 500 + 300 - 100 credit note; client Y: 200 + 92.
    expect(byClient.map((c) => [c.displayName, c.total])).toEqual([
      ["Client X", 1700],
      ["Client Y", 292],
    ]);
  });

  it("outstanding stays gross and includes published invoices (AC-2)", async () => {
    const out = await getOutstanding(ORG_A, db);
    expect(cents(out.total)).toBe(cents(EXPECTED.outstanding));
    expect(out.count).toBe(EXPECTED.outstandingCount);
    // All four are past due on the database date (due 2026-04-20).
    expect(out.overdueCount).toBe(EXPECTED.outstandingCount);
    expect(cents(out.overdueTotal)).toBe(cents(EXPECTED.outstanding));
  });

  it("never leaks the other organisation", async () => {
    const rev = await getRevenue(ORG_B, APRIL_START, APRIL_END, db);
    expect(rev.total).toBe(90000); // 99999 - 9999
    const exp = await getExpenseTotal(ORG_B, APRIL_START, APRIL_END, db);
    expect(exp.total).toBe(70000); // org B detects "registered" from its invoices
  });
});

describe("reports without VAT: not VAT registered (AC-9)", () => {
  let db: SeedDb;
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    await seedNetBasisOrgs(db, { vatRegistered: false });
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("keeps expenses at the full amount, revenue stays net", async () => {
    const [rev, exp, byCat, byPeriod] = await Promise.all([
      getRevenue(ORG_A, APRIL_START, APRIL_END, db),
      getExpenseTotal(ORG_A, APRIL_START, APRIL_END, db),
      getExpensesByCategory(ORG_A, APRIL_START, APRIL_END, db),
      getExpensesByPeriod(ORG_A, APRIL_START, APRIL_END, "month", db),
    ]);
    expect(cents(rev.total)).toBe(cents(EXPECTED.revenue));
    expect(cents(exp.total)).toBe(cents(EXPECTED.expensesGross));
    expect(cents(byCat.reduce((s, r) => s + r.total, 0))).toBe(
      cents(EXPECTED.expensesGross),
    );
    expect(cents(byPeriod.reduce((s, r) => s + r.total, 0))).toBe(
      cents(EXPECTED.expensesGross),
    );
    const profit = rev.total - exp.total;
    expect(cents(profit)).toBe(cents(EXPECTED.profitNotRegistered));
    expect(Math.round((profit / rev.total) * 1000) / 10).toBe(
      EXPECTED.marginNotRegistered,
    );
  });

  it("an explicit setting of org A does not change org B", async () => {
    expect(await resolveReclaimsVat(ORG_A, db)).toBe(false);
    // Org B has no setting and invoices with VAT: detected as registered.
    expect(await resolveReclaimsVat(ORG_B, db)).toBe(true);
    const expB = await getExpenseTotal(ORG_B, APRIL_START, APRIL_END, db);
    expect(expB.total).toBe(70000);
  });
});

describe("VAT status resolution (AC-9)", () => {
  let db: SeedDb;
  let teardown: () => Promise<void>;
  const ORGS = {
    unsetNoInvoices: "aaaaaaaa-0000-4000-8000-000000000001",
    unsetOnlyZeroVat: "aaaaaaaa-0000-4000-8000-000000000002",
    unsetWithVat: "aaaaaaaa-0000-4000-8000-000000000003",
    unsetOnlyDraftWithVat: "aaaaaaaa-0000-4000-8000-000000000004",
    yesZeroVat: "aaaaaaaa-0000-4000-8000-000000000005",
    noWithVat: "aaaaaaaa-0000-4000-8000-000000000006",
  };

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    const rows = Object.entries(ORGS).map(([k, id]) => ({
      id,
      name: k,
      slug: k.toLowerCase(),
      vatRegistered:
        k === "yesZeroVat" ? true : k === "noWithVat" ? false : null,
    }));
    await db.insert(organisations).values(rows);
    const add = async (
      orgId: string,
      status: number,
      tax: string,
      total = "100.00",
    ) => {
      const [c] = await db
        .insert(contacts)
        .values({ orgId, displayName: "C" })
        .returning();
      await db.insert(invoices).values({
        orgId,
        contactId: c.id,
        contactName: "C",
        invoiceNumber: `N-${Math.random()}`,
        issueDate: "2026-04-10",
        status,
        subtotal: total,
        taxAmount: tax,
        total,
        balance: total,
      });
    };
    await add(ORGS.unsetOnlyZeroVat, S.SENT, "0.00");
    await add(ORGS.unsetWithVat, S.PUBLISHED, "24.00", "124.00");
    await add(ORGS.unsetOnlyDraftWithVat, S.DRAFT, "24.00", "124.00");
    await add(ORGS.yesZeroVat, S.SENT, "0.00");
    await add(ORGS.noWithVat, S.SENT, "24.00", "124.00");
    // A reverse-charge registered exporter with only 0% invoices, setting yes:
    await db.insert(expenses).values({
      orgId: ORGS.yesZeroVat,
      expenseNumber: "E1",
      expenseDate: "2026-04-11",
      subtotal: "80.00",
      taxAmount: "20.00",
      total: "100.00",
    });
    await db.insert(expenses).values({
      orgId: ORGS.noWithVat,
      expenseNumber: "E2",
      expenseDate: "2026-04-11",
      subtotal: "80.00",
      taxAmount: "20.00",
      total: "100.00",
    });
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("uses the setting when set, detects from issued invoices when null", async () => {
    const r = (id: string) => resolveReclaimsVat(id, db);
    expect(await r(ORGS.unsetNoInvoices)).toBe(false);
    expect(await r(ORGS.unsetOnlyZeroVat)).toBe(false);
    expect(await r(ORGS.unsetWithVat)).toBe(true); // a published invoice counts
    expect(await r(ORGS.unsetOnlyDraftWithVat)).toBe(false);
    expect(await r(ORGS.yesZeroVat)).toBe(true);
    expect(await r(ORGS.noWithVat)).toBe(false);
    expect(await r("00000000-0000-4000-8000-00000000dead")).toBe(false);
  });

  it("a registered business with only 0% invoices still gets net expenses", async () => {
    const exp = await getExpenseTotal(
      ORGS.yesZeroVat,
      APRIL_START,
      APRIL_END,
      db,
    );
    expect(exp.total).toBe(80);
  });

  it("a business with VAT on invoices but setting 'no' keeps the full amount", async () => {
    const exp = await getExpenseTotal(
      ORGS.noWithVat,
      APRIL_START,
      APRIL_END,
      db,
    );
    expect(exp.total).toBe(100);
  });
});

describe("net amount reconciles with total - tax_amount (AC-3, AC-7)", () => {
  let db: SeedDb;
  let teardown: () => Promise<void>;
  const ORG = "bbbbbbbb-0000-4000-8000-000000000001";
  let contactId: string;
  let n = 0;
  const invoice = (v: {
    status: number;
    total: string;
    tax: string;
    subtotal?: string;
    inclusive?: boolean;
    rate?: string;
    date?: string;
    contactName?: string;
  }) =>
    db.insert(invoices).values({
      orgId: ORG,
      contactId,
      contactName: v.contactName ?? "C",
      invoiceNumber: `R-${++n}`,
      issueDate: v.date ?? "2026-04-10",
      status: v.status,
      usesInclusiveTax: v.inclusive ?? false,
      exchangeRate: v.rate ?? "1.000000",
      subtotal: v.subtotal ?? "0.00",
      taxAmount: v.tax,
      total: v.total,
      balance: v.total,
    });

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    await db
      .insert(organisations)
      .values({ id: ORG, name: "R", slug: "r", vatRegistered: true });
    [{ id: contactId }] = await db
      .insert(contacts)
      .values({ orgId: ORG, displayName: "C" })
      .returning();
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("holds for mixed rates, inclusive prices, foreign currency and reverse charge", async () => {
    // 24%: net 100, VAT 24. 13%: net 100, VAT 13. 0% (reverse charge): 100.
    // Inclusive 6% line of 25.93: net 24.46, VAT 1.47 (total stays 25.93).
    // USD at 0.9: net 50, VAT 12 -> 62 USD; counts 45 net in base currency.
    // subtotal is left at its 0.00 default on purpose: only
    // total - tax_amount may be read.
    await invoice({ status: S.SENT, total: "124.00", tax: "24.00" });
    await invoice({ status: S.PAID, total: "113.00", tax: "13.00" });
    await invoice({ status: S.PUBLISHED, total: "100.00", tax: "0.00" });
    await invoice({
      status: S.SENT,
      total: "25.93",
      tax: "1.47",
      inclusive: true,
    });
    await invoice({
      status: S.PARTIAL,
      total: "62.00",
      tax: "12.00",
      rate: "0.900000",
    });
    const rev = await getRevenue(ORG, APRIL_START, APRIL_END, db);
    // 100 + 100 + 100 + 24.46 + 45 = 369.46
    expect(cents(rev.total)).toBe(36946);
    expect(rev.count).toBe(5);
  });

  it("a published invoice with a full published credit note adds exactly zero (AC-3)", async () => {
    const [c2] = await db
      .insert(contacts)
      .values({ orgId: ORG, displayName: "Credited" })
      .returning();
    await db.insert(invoices).values({
      orgId: ORG,
      contactId: c2.id,
      contactName: "Credited",
      invoiceNumber: "PUB-1",
      issueDate: "2026-04-15",
      status: S.PUBLISHED,
      subtotal: "300.00",
      taxAmount: "72.00",
      total: "372.00",
      balance: "372.00",
    });
    await db.insert(creditNotes).values({
      orgId: ORG,
      contactId: c2.id,
      contactName: "Credited",
      creditNoteNumber: "PUB-CN-1",
      issueDate: "2026-04-16",
      status: CN.PUBLISHED,
      subtotal: "300.00",
      taxAmount: "72.00",
      total: "372.00",
      reason: CREDIT_NOTE_REASON.RETURN,
    });
    const [rev, byClient, byPeriod] = await Promise.all([
      getRevenue(ORG, APRIL_START, APRIL_END, db),
      getRevenueByClient(ORG, APRIL_START, APRIL_END, db),
      getRevenueByPeriod(ORG, APRIL_START, APRIL_END, "month", db),
    ]);
    // 369.46 from the previous test plus 0.00 from the credited invoice.
    expect(cents(rev.total)).toBe(36946);
    expect(rev.count).toBe(6);
    expect(byClient.find((c) => c.displayName === "Credited")?.total).toBe(0);
    expect(cents(byPeriod.reduce((s, r) => s + r.total, 0))).toBe(36946);
  });

  it("imported expense with subtotal = total and a real tax amount nets correctly", async () => {
    await db.insert(expenses).values({
      orgId: ORG,
      expenseNumber: "IMP-1",
      expenseDate: "2026-04-11",
      subtotal: "124.00", // the importer writes total here
      taxAmount: "24.00",
      total: "124.00",
    });
    await db.insert(expenses).values({
      orgId: ORG,
      expenseNumber: "IMP-2",
      expenseDate: "2026-04-12",
      subtotal: "50.00",
      taxAmount: "0.00",
      total: "50.00",
    });
    const exp = await getExpenseTotal(ORG, APRIL_START, APRIL_END, db);
    expect(exp.total).toBe(150);
  });

  it("a draft and a cancelled invoice change nothing", async () => {
    const before = await getRevenue(ORG, APRIL_START, APRIL_END, db);
    await invoice({ status: S.DRAFT, total: "9999.00", tax: "0.00" });
    await invoice({ status: S.CANCELLED, total: "8888.00", tax: "0.00" });
    const after = await getRevenue(ORG, APRIL_START, APRIL_END, db);
    expect(after).toEqual(before);
    const out = await getOutstanding(ORG, db);
    expect(out.total).toBeLessThan(2000);
  });

  it("a bad import with tax above total shows a negative net, not hidden", async () => {
    await invoice({
      status: S.SENT,
      total: "10.00",
      tax: "30.00",
      date: "2026-05-02",
    });
    const rev = await getRevenue(
      ORG,
      new Date("2026-05-01T00:00:00Z"),
      new Date("2026-05-31T00:00:00Z"),
      db,
    );
    expect(rev.total).toBe(-20);
  });

  it("revenue by client adds up to revenue when a client has only a credit note (AC-1)", async () => {
    const [onlyCredit] = await db
      .insert(contacts)
      .values({ orgId: ORG, displayName: "Credit Only" })
      .returning();
    await invoice({
      status: S.SENT,
      total: "124.00",
      tax: "24.00",
      date: "2026-06-05",
    });
    await db.insert(creditNotes).values({
      orgId: ORG,
      contactId: onlyCredit.id,
      contactName: "Credit Only",
      creditNoteNumber: "ONLY-CN-1",
      issueDate: "2026-06-06",
      status: CN.PUBLISHED,
      subtotal: "50.00",
      taxAmount: "12.00",
      total: "62.00",
      reason: CREDIT_NOTE_REASON.RETURN,
    });
    const start = new Date("2026-06-01T00:00:00Z");
    const end = new Date("2026-06-30T00:00:00Z");
    const [rev, byClient, top1] = await Promise.all([
      getRevenue(ORG, start, end, db),
      getRevenueByClient(ORG, start, end, db),
      getRevenueByClient(ORG, start, end, db, { limit: 1 }),
    ]);
    expect(cents(rev.total)).toBe(5000); // 100 - 50
    expect(
      byClient.map((c) => [c.displayName, c.total, c.invoiceCount]),
    ).toEqual([
      ["C", 100, 1],
      ["Credit Only", -50, 0],
    ]);
    expect(cents(byClient.reduce((s, c) => s + c.total, 0))).toBe(
      cents(rev.total),
    );
    expect(top1.map((c) => c.displayName)).toEqual(["C"]);
  });
});
