import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  seedNetBasisOrgs,
  ORG_A,
  EXPECTED,
  type SeedDb,
} from "./helpers/reports-net-basis-seed";

// Dashboard, P&L page, CSV, the chat tools and the tool catalogue must show
// the same revenue, expenses, profit and outstanding for the same period.

const { dbHolder, sessionHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  sessionHolder: { vatRegistered: true as boolean | null },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({
  getSession: async () => ({
    user: { id: "u1", name: "U", email: "u@example.test", locale: "en" },
    org: {
      id: "11111111-1111-4111-8111-111111111111",
      countryCode: "GR",
      defaultCurrency: "EUR",
      vatRegistered: sessionHolder.vatRegistered,
    },
    role: "owner",
  }),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

import { getDashboardData } from "@/app/(app)/dashboard/actions";
import { getPnlReport, exportPnlCsv } from "@/app/(app)/reports/actions";
import { createGetRevenueSummaryTool } from "@/lib/ai/tools/get-revenue-summary";
import { createGetExpenseSummaryTool } from "@/lib/ai/tools/get-expense-summary";
import { createGetOutstandingInvoicesTool } from "@/lib/ai/tools/get-outstanding-invoices";
import { runCatalogueTool, buildToolContext } from "@/lib/tool-catalogue";
import type { Db } from "@opentab/db";

const cents = (n: number) => Math.round(n * 100);

describe.each([
  {
    vatRegistered: true,
    expenses: EXPECTED.expensesNet,
    profit: EXPECTED.profitVatRegistered,
  },
  {
    vatRegistered: false,
    expenses: EXPECTED.expensesGross,
    profit: EXPECTED.profitNotRegistered,
  },
])("one number per fact, vat_registered = $vatRegistered", (c) => {
  let db: SeedDb;
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    dbHolder.current = db;
    sessionHolder.vatRegistered = c.vatRegistered;
    await seedNetBasisOrgs(db, { vatRegistered: c.vatRegistered });
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("dashboard, P&L, CSV, chat tools and catalogue agree", async () => {
    const dash = await getDashboardData("all");
    const pnl = await getPnlReport("2026-04-01", "2026-04-30");
    const csv = await exportPnlCsv("2026-04-01", "2026-04-30");

    expect(cents(dash.revenue.value)).toBe(cents(EXPECTED.revenue));
    expect(cents(dash.expenses.value)).toBe(cents(c.expenses));
    expect(cents(dash.netProfit.value)).toBe(cents(c.profit));
    expect(cents(dash.outstanding.value)).toBe(cents(EXPECTED.outstanding));
    expect(dash.expensesExcludeVat).toBe(c.vatRegistered);

    expect(cents(pnl.revenue.total)).toBe(cents(dash.revenue.value));
    expect(cents(pnl.expenses.total)).toBe(cents(dash.expenses.value));
    expect(cents(pnl.netProfit)).toBe(cents(dash.netProfit.value));
    expect(pnl.expensesExcludeVat).toBe(c.vatRegistered);

    // Dashboard by client and by category add up to the same totals.
    const sum = (rows: { total: number }[]) =>
      cents(rows.reduce((s, r) => s + r.total, 0));
    expect(sum(dash.revenueByClient)).toBe(cents(dash.revenue.value));
    expect(sum(dash.expensesByCategory)).toBe(cents(dash.expenses.value));
    expect(sum(pnl.revenue.byClient)).toBe(cents(pnl.revenue.total));
    expect(sum(pnl.revenue.byPeriod)).toBe(cents(pnl.revenue.total));

    // CSV
    const lines = csv.split("\n");
    expect(lines).toContain("Basis,Revenue,Excluding VAT");
    expect(lines).toContain(
      `Basis,Expenses,${c.vatRegistered ? "Excluding VAT" : "Including VAT"}`,
    );
    expect(lines).toContain(`Revenue,Total,${EXPECTED.revenue.toFixed(2)}`);
    expect(lines).toContain(`Expenses,Total,${c.expenses.toFixed(2)}`);
    expect(lines).toContain(`Summary,Net Profit,${c.profit.toFixed(2)}`);

    // Chat tools (April 2026)
    const input = { period: "month", year: 2026, month: 4 };
    const rev = (await createGetRevenueSummaryTool(ORG_A).execute(input)) as {
      total: number;
      invoiceCount: number;
    };
    const exp = (await createGetExpenseSummaryTool(ORG_A).execute(input)) as {
      total: number;
    };
    const out = (await createGetOutstandingInvoicesTool(ORG_A).execute({})) as {
      totalOutstanding: number;
    };
    expect(cents(rev.total)).toBe(cents(EXPECTED.revenue));
    expect(rev.invoiceCount).toBe(EXPECTED.invoiceCount);
    expect(cents(exp.total)).toBe(cents(c.expenses));
    expect(cents(out.totalOutstanding)).toBe(cents(EXPECTED.outstanding));

    // Tool catalogue
    const ctx = buildToolContext({
      userId: "33333333-3333-4333-8333-333333333333",
      locale: "en",
      orgId: ORG_A,
      countryCode: "GR",
      baseCurrency: "EUR",
      role: "owner",
      timeZone: "UTC",
      now: () => new Date("2026-07-15T12:00:00Z"),
      db: db as unknown as Db,
    });
    const cat = (await runCatalogueTool("get_revenue_summary", ctx, {
      period: "custom",
      from: "2026-04-01",
      to: "2026-04-30",
    })) as { total: number; invoiceCount: number };
    expect(cents(cat.total)).toBe(cents(EXPECTED.revenue));
    expect(cat.invoiceCount).toBe(EXPECTED.invoiceCount);
    const unpaid = (await runCatalogueTool(
      "list_unpaid_invoices",
      ctx,
      {},
    )) as { totals: { outstanding: number; count: number } };
    expect(cents(unpaid.totals.outstanding)).toBe(cents(EXPECTED.outstanding));
    expect(unpaid.totals.count).toBe(EXPECTED.outstandingCount);
  });
});
