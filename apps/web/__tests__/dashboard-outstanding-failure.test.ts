import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { organisations, users } from "@opentab/db/schema";

const { dbHolder, outstandingFails } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  outstandingFails: { value: false },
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
  return {
    ...actual,
    getOutstanding: (...args: Parameters<typeof actual.getOutstanding>) =>
      outstandingFails.value
        ? Promise.reject(new Error("db down"))
        : actual.getOutstanding(...args),
  };
});

import { getDashboardData } from "@/app/(app)/dashboard/actions";

const ORG = "11111111-1111-4111-8111-111111111111";

describe("dashboard data when the Outstanding query fails", () => {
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
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("marks Outstanding unavailable and still loads the other cards", async () => {
    outstandingFails.value = true;
    const data = await getDashboardData("month");
    expect(data.outstanding.unavailable).toBe(true);
    expect(data.revenue.value).toBe(0);
    expect(data.netProfit.value).toBe(0);
  });

  it("does not mark it when the query works", async () => {
    outstandingFails.value = false;
    const data = await getDashboardData("month");
    expect(data.outstanding.unavailable).toBe(false);
  });
});
