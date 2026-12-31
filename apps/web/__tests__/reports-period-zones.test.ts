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
import { organisations, contacts, users } from "@opentab/db/schema";
import { SALE, insertInvoices } from "./helpers/sale-rows";
import { eq } from "drizzle-orm";

// The server runs in Athens time; report periods must still follow the
// user's own calendar date.
const { dbHolder, sessionHolder } = vi.hoisted(() => {
  process.env.TZ = "Europe/Athens";
  return {
    dbHolder: { current: null as unknown },
    sessionHolder: { countryCode: "GR" as string | null },
  };
});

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
      countryCode: sessionHolder.countryCode,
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
import { resolveReportPeriod } from "@/__tests__/helpers/report-actions";

const ORG = "11111111-1111-4111-8111-111111111111";
type SeedDb = Awaited<ReturnType<typeof createTestDb>>["db"];

// Midnight in Athens on 1 December is still 30 November in UTC.
const LATE_NOV_UTC = new Date("2026-11-30T23:30:00Z");

describe("report periods follow the user's calendar date", () => {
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
    await db
      .insert(users)
      .values({ id: "u1", email: "u@example.test", name: "U" });
    const [c] = await db
      .insert(contacts)
      .values({ orgId: ORG, displayName: "Client" })
      .returning();
    // One 100 EUR invoice on each of the last day of November and the first
    // and last day of December.
    await insertInvoices(
      db,
      ["2026-11-30", "2026-12-01", "2026-12-31"].map((d, i) => ({
        orgId: ORG,
        contactId: c.id,
        contactName: "Client",
        number: `INV-${i}`,
        issueDate: d,
        dueDate: d,
        status: SALE.PAID,
        currencyCode: "EUR",
        exchangeRate: "1.000000",
        subtotal: "100.00",
        taxAmount: "0.00",
        total: "100.00",
        balance: "0.00",
      })),
    );
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });
  afterEach(async () => {
    vi.useRealTimers();
    sessionHolder.countryCode = "GR";
    await db.update(users).set({ timezone: "UTC" }).where(eq(users.id, "u1"));
  });

  const at = async (now: Date, timezone: string, country: string | null) => {
    sessionHolder.countryCode = country;
    await db.update(users).set({ timezone }).where(eq(users.id, "u1"));
    vi.useFakeTimers({ toFake: ["Date"], now });
  };

  it.each([
    ["Pacific/Auckland", "GR", "2026-12-01", "2026-12-31", 200],
    ["America/Los_Angeles", "GR", "2026-11-01", "2026-11-30", 100],
    ["UTC", "GR", "2026-12-01", "2026-12-31", 200],
    ["UTC", null, "2026-11-01", "2026-11-30", 100],
  ])(
    "30 Nov 23:30 UTC, saved zone %s, country %s: month %s to %s",
    async (zone, country, start, end, revenue) => {
      await at(LATE_NOV_UTC, zone, country);
      expect(await resolveReportPeriod("month")).toEqual({ start, end });
      const data = await getDashboardData("month");
      expect(data.revenue.value).toBe(revenue);
    },
  );

  it("fills the buttons from the same date rule", async () => {
    await at(LATE_NOV_UTC, "Pacific/Auckland", null);
    expect(await resolveReportPeriod("lastMonth")).toEqual({
      start: "2026-11-01",
      end: "2026-11-30",
    });
    expect(await resolveReportPeriod("quarter")).toEqual({
      start: "2026-10-01",
      end: "2026-12-31",
    });
    expect(await resolveReportPeriod("lastYear")).toEqual({
      start: "2025-01-01",
      end: "2025-12-31",
    });
  });

  it("rejects an unknown button", async () => {
    await expect(resolveReportPeriod("decade" as "month")).rejects.toThrow();
  });
});
