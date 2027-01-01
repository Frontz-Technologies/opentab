import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { organisations, contacts, users } from "@opentab/db/schema";
import {
  SALE,
  insertCreditNotes,
  insertInvoices,
  type SaleStatus,
} from "./helpers/sale-rows";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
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
      countryCode: "CH",
      defaultCurrency: "EUR",
      vatRegistered: true,
    },
    role: "owner",
  }),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

import { getDashboardData } from "@/__tests__/helpers/report-actions";
import { getPnlReport } from "@/__tests__/helpers/report-actions";
import messages from "@/messages/en.json";
import { searchDocuments, type SearchInput } from "@/lib/books";
import { saleSearchInput } from "@/app/(app)/invoices/sale-params";
import {
  runCatalogueTool,
  buildToolContext,
} from "./helpers/tool-catalogue-db";
import { documents } from "@opentab/db/schema";
import { seedBill } from "./helpers/purchase-view";

const ORG = "11111111-1111-4111-8111-111111111111";
const TODAY = "2026-12-10";
type SeedDb = Awaited<ReturnType<typeof createTestDb>>["db"];

type Row = {
  status: SaleStatus;
  issueDate: string;
  dueDate: string | null;
  total: string;
  balance: string;
};

// Today is 10 December 2026.
//   overdue: due 9 Dec (100) and due 1 Nov (50); 2 invoices, 150
//   not overdue: due today (200), part-paid with balance 0, no due date
//   issued 5 Dec 2025 and paid: 400, the "same dates last year" revenue
const ROWS: Row[] = [
  {
    status: SALE.SENT,
    issueDate: "2026-12-02",
    dueDate: "2026-12-09",
    total: "100.00",
    balance: "100.00",
  },
  {
    status: SALE.SENT,
    issueDate: "2026-12-02",
    dueDate: TODAY,
    total: "200.00",
    balance: "200.00",
  },
  {
    status: SALE.SENT,
    issueDate: "2026-12-02",
    dueDate: "2026-12-01",
    total: "300.00",
    balance: "0.00",
  },
  {
    status: SALE.SENT,
    issueDate: "2026-12-02",
    dueDate: null,
    total: "10.00",
    balance: "10.00",
  },
  {
    status: SALE.PAID,
    issueDate: "2025-12-05",
    dueDate: "2025-12-20",
    total: "400.00",
    balance: "0.00",
  },
  {
    status: SALE.SENT,
    issueDate: "2026-11-01",
    dueDate: "2026-11-01",
    total: "50.00",
    balance: "50.00",
  },
];

describe("overdue and the earlier period are one rule", () => {
  let db: SeedDb;
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    dbHolder.current = db;
    await db
      .insert(organisations)
      .values(
        testOrg({ id: ORG, name: "Org", slug: "org", defaultCurrency: "EUR" }),
      );
    await db.insert(users).values({
      id: "u1",
      email: "u@example.test",
      name: "U",
      timezone: "UTC",
    });
    const [c] = await db
      .insert(contacts)
      .values({ orgId: ORG, displayName: "Client" })
      .returning();
    await insertInvoices(
      db,
      ROWS.map((r, i) => ({
        orgId: ORG,
        contactId: c.id,
        contactName: "Client",
        number: `INV-${i}`,
        currencyCode: "EUR",
        exchangeRate: "1.000000",
        subtotal: r.total,
        taxAmount: "0.00",
        ...r,
      })),
    );
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY}T12:00:00Z`) });
  }, 60_000);
  afterAll(async () => {
    vi.useRealTimers();
    await teardown();
  });
  afterEach(() => {
    vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
  });

  it("counts the overdue invoices and their total", async () => {
    const data = await getDashboardData("month");
    expect(data.outstanding.overdueCount).toBe(2);
    expect(data.outstanding.overdueTotal).toBe(150);
  });

  it("counts on the user's calendar day, not the database's", async () => {
    // 23:30 UTC on 9 December is already 10 December in Athens.
    vi.setSystemTime(new Date("2026-12-09T23:30:00Z"));
    await db
      .update(users)
      .set({ timezone: "Europe/Athens" })
      .where(eq(users.id, "u1"));
    try {
      const data = await getDashboardData("month");
      expect(data.outstanding.overdueCount).toBe(2);
    } finally {
      await db.update(users).set({ timezone: "UTC" }).where(eq(users.id, "u1"));
    }
  });

  it("an invoice due today is not overdue until tomorrow", async () => {
    vi.setSystemTime(new Date("2026-12-11T12:00:00Z"));
    const data = await getDashboardData("month");
    expect(data.outstanding.overdueCount).toBe(3);
  });

  it("compares with the same dates last year and says the month is not over", async () => {
    const data = await getDashboardData("month");
    const tool = (await runCatalogueTool(
      "get_revenue_summary",
      buildToolContext({
        userId: "u1",
        locale: "en",
        orgId: ORG,
        countryCode: "CH",
        baseCurrency: "EUR",
        role: "owner",
        timeZone: "UTC",
        db: db as never,
      }),
      { period: "this_month" },
    )) as { comparison: { total: number } };

    expect(data.revenue.previousValue).toBe(400);
    expect(data.revenue.previousValue).toBe(tool.comparison.total);
    expect(data.revenue.changePercent).toBe(52.5);
    expect(data.comparisonLabel).toBe("comparedWithSoFar");
    // Up 52.5% so far, but the month is not over: no "Revenue is up".
    expect(data.insights.map((i) => i.id)).not.toContain("revenue-trend");
  });

  const toolCtx = () =>
    buildToolContext({
      userId: "u1",
      locale: "en",
      orgId: ORG,
      countryCode: "CH",
      baseCurrency: "EUR",
      role: "owner",
      timeZone: "UTC",
      db: db as never,
    });

  it("the chat tool lists the same overdue invoices and totals as the dashboard", async () => {
    const data = await getDashboardData("month");
    const tool = (await runCatalogueTool("list_unpaid_invoices", toolCtx(), {
      filter: "overdue",
    })) as {
      totals: { overdue: number; overdueCount: number };
      invoices: { number: string | null; balance: number }[];
    };
    expect(tool.totals.overdueCount).toBe(data.outstanding.overdueCount);
    expect(tool.totals.overdue).toBe(data.outstanding.overdueTotal);
    // Paid and zero-balance invoices are never overdue, whatever the due date.
    expect(tool.invoices.map((i) => i.number).sort()).toEqual([
      "INV-0",
      "INV-5",
    ]);
  });

  it("the overdue count is the number of rows of the list's overdue filter", async () => {
    const [c] = await db.select().from(contacts);
    const late = (number: string, over = {}) => ({
      orgId: ORG,
      contactId: c.id,
      contactName: "Client",
      number,
      issueDate: "2026-11-02",
      dueDate: "2026-11-20",
      total: "70.00",
      balance: "70.00",
      status: SALE.SENT,
      ...over,
    });
    // Past due, but not overdue: credited in full, void, and a draft.
    const [credited] = await insertInvoices(db, late("INV-credited"));
    await insertCreditNotes(db, {
      orgId: ORG,
      contactId: c.id,
      number: "CN-1",
      issueDate: "2026-11-03",
      total: "70.00",
      status: SALE.SENT,
      invoiceId: credited.id,
    });
    await insertInvoices(db, late("INV-void", { status: SALE.CANCELLED }));
    await insertInvoices(db, late("INV-draft", { status: SALE.DRAFT }));

    const data = await getDashboardData("month");
    const list = await searchDocuments(
      db as never,
      {
        orgId: ORG,
        kinds: ["invoice"],
        ...saleSearchInput({ filter: "overdue" }, TODAY),
      } as SearchInput,
    );
    expect(list.rows.map((r) => r.doc.number).sort()).toEqual([
      "INV-0",
      "INV-5",
    ]);
    expect(data.outstanding.overdueCount).toBe(list.rows.length);
  });

  it("the dashboard and the P&L report compare with the same dates last year", async () => {
    const data = await getDashboardData("month");
    const pnl = await getPnlReport("2026-12-01", "2026-12-31");
    const tool = (await runCatalogueTool("get_revenue_summary", toolCtx(), {
      period: "this_month",
    })) as { comparison: { start: string; end: string; deltaPercent: number } };

    expect(tool.comparison.start).toBe("2025-12-01");
    expect(tool.comparison.end).toBe("2025-12-31");
    expect(data.revenue.changePercent).toBe(tool.comparison.deltaPercent);
    expect(pnl.comparison.revenueChange).toBe(tool.comparison.deltaPercent);
    expect(messages.dashboard.comparedWith).toBe("vs same dates last year");
  });

  it("the P&L says when the period is not over yet, as the dashboard does", async () => {
    const running = await getPnlReport("2026-12-01", "2026-12-31");
    const over = await getPnlReport("2026-11-01", "2026-11-30");
    expect(running.comparison.periodRunning).toBe(true);
    expect(over.comparison.periodRunning).toBe(false);
  });

  describe("a period runs to the end of its last day in the user's time zone", () => {
    const inZone = async (zone: string, at: string) => {
      vi.setSystemTime(new Date(at));
      await db.update(users).set({ timezone: zone }).where(eq(users.id, "u1"));
    };
    afterEach(async () => {
      await db.update(users).set({ timezone: "UTC" }).where(eq(users.id, "u1"));
    });

    it.each(["Europe/Athens", "America/Los_Angeles"])(
      "on the last day of the month, in %s, both say the period is not over",
      async (zone) => {
        await inZone(zone, "2026-12-31T12:00:00Z");
        const data = await getDashboardData("month");
        const pnl = await getPnlReport("2026-12-01", "2026-12-31");
        expect(data.comparisonLabel).toBe("comparedWithSoFar");
        expect(pnl.comparison.periodRunning).toBe(true);
      },
    );

    it("the day after, the P&L says the period is over", async () => {
      await inZone("Europe/Athens", "2027-01-01T12:00:00Z");
      const pnl = await getPnlReport("2026-12-01", "2026-12-31");
      expect(pnl.comparison.periodRunning).toBe(false);
    });

    it("the zone decides the day: 05:00 UTC on 1 January is still 31 December in Los Angeles", async () => {
      await inZone("America/Los_Angeles", "2027-01-01T05:00:00Z");
      const la = await getPnlReport("2026-12-01", "2026-12-31");
      expect(la.comparison.periodRunning).toBe(true);
      await inZone("Europe/Athens", "2027-01-01T05:00:00Z");
      const athens = await getPnlReport("2026-12-01", "2026-12-31");
      expect(athens.comparison.periodRunning).toBe(false);
    });
  });

  it("shows no percentage when the earlier profit was a loss", async () => {
    const row = await seedBill(db, ORG, {
      expenseDate: "2025-12-05",
      total: "1000.00",
      taxAmount: "0.00",
    });
    try {
      // Last December: revenue 400, expenses 1000, profit -600. This
      // December has a profit.
      const data = await getDashboardData("month");
      const pnl = await getPnlReport("2026-12-01", "2026-12-31");
      expect(data.netProfit.previousValue).toBeLessThan(0);
      expect(data.netProfit.value).toBeGreaterThan(0);
      expect(data.netProfit.changePercent).toBeNull();
      expect(pnl.comparison.profitChange).toBeNull();
    } finally {
      await db.delete(documents).where(eq(documents.id, row.id));
    }
  });

  it("the insight numbers equal the cards beside them", async () => {
    // The last 30 days end today, so the revenue insight is not held back.
    const data = await getDashboardData("30days");
    const revenue = data.insights.find((c) => c.id === "revenue-trend");
    const overdue = data.insights.find((c) => c.id === "overdue-invoices");

    expect(data.revenue.changePercent).toBe(52.5);
    expect(revenue?.percent?.change).toBe(data.revenue.changePercent);
    expect(overdue?.money?.amount?.amount).toBe(data.outstanding.overdueTotal);
    expect(overdue?.values?.count).toBe(data.outstanding.overdueCount);
  });

  it("has no earlier period for all time", async () => {
    const data = await getDashboardData("all");
    expect(data.revenue.previousValue).toBeNull();
    expect(data.comparisonLabel).toBeNull();
  });

  it("the last 30 days end today, so the comparison is a whole period", async () => {
    const data = await getDashboardData("30days");
    expect(data.comparisonLabel).toBe("comparedWith");
  });

  it("the last 30 days start 29 days back, in the period and its comparison", async () => {
    const [c] = await db.select().from(contacts);
    const add = (issueDate: string, total: string, n: string) =>
      insertInvoices(db, {
        orgId: ORG,
        contactId: c.id,
        contactName: "Client",
        number: `INV-edge-${n}`,
        currencyCode: "EUR",
        exchangeRate: "1.000000",
        subtotal: total,
        taxAmount: "0.00",
        total,
        balance: "0.00",
        status: SALE.PAID,
        issueDate,
        dueDate: null,
      });
    const base = await getDashboardData("30days");

    // 10 November is the 31st day back from 10 December: out, and so is the
    // same date a year earlier.
    await add("2026-11-10", "999.00", "a");
    await add("2025-11-10", "888.00", "b");
    const outside = await getDashboardData("30days");
    expect(outside.revenue.value).toBe(base.revenue.value);
    expect(outside.revenue.previousValue).toBe(base.revenue.previousValue);

    // 11 November is the 30th day: in.
    await add("2026-11-11", "7.00", "c");
    await add("2025-11-11", "6.00", "d");
    const inside = await getDashboardData("30days");
    expect(inside.revenue.value).toBe((base.revenue.value ?? 0) + 7);
    expect(inside.revenue.previousValue).toBe(
      (base.revenue.previousValue ?? 0) + 6,
    );
  });
});
