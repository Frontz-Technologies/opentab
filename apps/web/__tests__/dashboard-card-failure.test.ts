import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  vi,
} from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  users,
  contacts,
  invoices,
  INVOICE_STATUS as S,
} from "@opentab/db/schema";

const { dbHolder, failing } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  failing: new Set<string>(),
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
      countryCode: null,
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
    getRevenue: maybeFail("revenue", actual.getRevenue),
    getExpenseTotal: maybeFail("expenses", actual.getExpenseTotal),
    getOutstanding: maybeFail("outstanding", actual.getOutstanding),
  };
});

import { getDashboardData } from "@/app/(app)/dashboard/actions";

const ORG = "11111111-1111-4111-8111-111111111111";

describe("dashboard data when a card's query fails", () => {
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const created = await createTestDb();
    teardown = created.teardown;
    dbHolder.current = created.db;
    await created.db
      .insert(organisations)
      .values({ id: ORG, name: "Org", slug: "org", defaultCurrency: "EUR" });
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
    const today = new Date().toISOString().slice(0, 10);
    await created.db.insert(invoices).values({
      orgId: ORG,
      contactId: c.id,
      contactName: "Client",
      invoiceNumber: "INV-1",
      currencyCode: "EUR",
      exchangeRate: "1.000000",
      subtotal: "100.00",
      taxAmount: "0.00",
      total: "100.00",
      balance: "100.00",
      status: S.SENT,
      issueDate: today,
      dueDate: today,
    });
  }, 60_000);
  afterEach(() => failing.clear());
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
});
