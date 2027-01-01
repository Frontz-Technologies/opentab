import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  vi,
} from "vitest";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { organisations, users, contacts } from "@opentab/db/schema";
import { SALE, insertInvoices } from "./helpers/sale-rows";

const { dbHolder, failing, revenueCalls, logError } = vi.hoisted(() => ({
  logError: vi.fn(),
  revenueCalls: { n: 0 },
  dbHolder: { current: null as unknown },
  failing: new Set<string>(),
}));

vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: logError }),
  currentTraceId: () => undefined,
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
vi.mock("@/lib/reports/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/reports/queries")>();
  // A query named in `failing` rejects; the others run for real.
  const maybeFail =
    <A extends unknown[], R>(name: string, fn: (...a: A) => Promise<R>) =>
    (...args: A) =>
      failing.has(name) ? Promise.reject(new Error("db down")) : fn(...args);
  return {
    ...actual,
    // "revenue-current" fails only the first call: the current period, not
    // the comparison with last year.
    getRevenue: (...args: Parameters<typeof actual.getRevenue>) =>
      failing.has("revenue-empty")
        ? Promise.resolve({ total: 0, count: 0 })
        : failing.has("revenue-current") && revenueCalls.n++ === 0
          ? Promise.reject(new Error("db down"))
          : maybeFail("revenue", actual.getRevenue)(...args),
    getExpenseTotal: maybeFail("expenses", actual.getExpenseTotal),
    getOutstanding: maybeFail("outstanding", actual.getOutstanding),
  };
});

import {
  getDashboardData,
  hasAnyData,
} from "@/__tests__/helpers/report-actions";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];
const ORG = "11111111-1111-4111-8111-111111111111";

describe("dashboard data when a card's query fails", () => {
  let teardown: () => Promise<void>;
  let contactId: string;

  beforeAll(async () => {
    const created = await createTestDb();
    teardown = created.teardown;
    dbHolder.current = created.db;
    await created.db
      .insert(organisations)
      .values(
        testOrg({ id: ORG, name: "Org", slug: "org", defaultCurrency: "EUR" }),
      );
    await created.db.insert(users).values({
      id: "u1",
      email: "u@example.test",
      name: "U",
      timezone: "UTC",
    });
    const [c] = await created.db
      .insert(contacts)
      .values({ orgId: ORG, displayName: "Client" })
      .returning();
    contactId = c.id;
    const today = new Date().toISOString().slice(0, 10);
    await insertInvoices(created.db, {
      orgId: ORG,
      contactId: c.id,
      contactName: "Client",
      number: "INV-1",
      currencyCode: "EUR",
      exchangeRate: "1.000000",
      subtotal: "100.00",
      taxAmount: "0.00",
      total: "100.00",
      balance: "100.00",
      status: SALE.SENT,
      issueDate: today,
      dueDate: today,
    });
  }, 60_000);
  afterEach(() => {
    failing.clear();
    logError.mockClear();
    revenueCalls.n = 0;
  });
  afterAll(async () => {
    await teardown();
  });

  it("marks no card unavailable when every query works", async () => {
    const data = await getDashboardData("all");
    expect(data.revenue.value).toBe(100);
    expect(data.outstanding.value).toBe(100);
    for (const card of [
      data.revenue,
      data.expenses,
      data.outstanding,
      data.netProfit,
    ]) {
      expect(card.unavailable).toBe(false);
    }
  });

  it("marks Outstanding unavailable and keeps the other cards", async () => {
    failing.add("outstanding");
    const data = await getDashboardData("all");
    expect(data.outstanding.unavailable).toBe(true);
    expect(data.revenue.unavailable).toBe(false);
    expect(data.revenue.value).toBe(100);
    expect(data.netProfit.unavailable).toBe(false);
  });

  it("marks Revenue and Net profit unavailable when revenue fails", async () => {
    failing.add("revenue");
    const data = await getDashboardData("all");
    expect(data.revenue.unavailable).toBe(true);
    expect(data.netProfit.unavailable).toBe(true);
    expect(data.expenses.unavailable).toBe(false);
    expect(data.outstanding.unavailable).toBe(false);
    expect(data.outstanding.value).toBe(100);
  });

  it("marks Expenses and Net profit unavailable when expenses fail", async () => {
    failing.add("expenses");
    const data = await getDashboardData("all");
    expect(data.expenses.unavailable).toBe(true);
    expect(data.netProfit.unavailable).toBe(true);
    expect(data.revenue.unavailable).toBe(false);
    expect(data.revenue.value).toBe(100);
  });

  it("shows no revenue-trend insight when revenue failed", async () => {
    // Last year's same dates had revenue; the current figure did not load.
    const lastYear = new Date();
    lastYear.setUTCFullYear(lastYear.getUTCFullYear() - 1);
    await insertInvoices(dbHolder.current as TestDb, {
      orgId: ORG,
      contactId,
      contactName: "Client",
      number: "INV-OLD",
      currencyCode: "EUR",
      exchangeRate: "1.000000",
      subtotal: "100.00",
      taxAmount: "0.00",
      total: "100.00",
      balance: "0.00",
      status: SALE.PAID,
      issueDate: lastYear.toISOString().slice(0, 10),
    });
    failing.add("revenue-current");
    const data = await getDashboardData("30days");
    expect(data.revenue.unavailable).toBe(true);
    expect(data.insights.map((i) => i.id)).not.toContain("revenue-trend");
  });

  it("still says there is data when revenue keeps failing", async () => {
    failing.add("revenue");
    await expect(hasAnyData()).resolves.toBe(true);
  });

  it("still says there is data when expenses keep failing", async () => {
    // No revenue either, so only the failed expenses can say "has data".
    failing.add("expenses");
    failing.add("revenue-empty");
    await expect(hasAnyData()).resolves.toBe(true);
  });

  it("logs a failed query once, with its name and no figures", async () => {
    failing.add("outstanding");
    await getDashboardData("all");
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError).toHaveBeenCalledWith("dashboard query failed", {
      orgId: ORG,
      query: "outstanding",
      errorName: "Error",
    });
  });
});
