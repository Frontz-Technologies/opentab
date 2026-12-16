import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import {
  setupToolDb,
  addContact,
  addInvoice,
  INVOICE_STATUS as S,
  ORG_A,
  type TestDb,
} from "./helpers/tool-catalogue-db";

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
      countryCode: "GR",
      defaultCurrency: "EUR",
      vatRegistered: true,
    },
    role: "owner",
  }),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

import { getDashboardData } from "@/app/(app)/dashboard/actions";
import { withClientShares } from "@/lib/reports";

// Eleven clients: Big 1100 and ten of 100, so all revenue is 2100.
// The chart shows ten, but the share base is all eleven:
//   Big 1100 / 2100 = 52.4. A base of the ten shown (1100 + 9 x 100 = 2000)
//   would give 55.0.
describe("dashboard client shares", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    dbHolder.current = db;
    const invoice = async (name: string, amount: number) =>
      addInvoice(db, {
        orgId: ORG_A,
        contactId: await addContact(db, ORG_A, name),
        contactName: name,
        issueDate: "2026-06-10",
        status: S.SENT,
        total: amount.toFixed(2),
      });
    await invoice("Big", 1100);
    for (let i = 1; i <= 10; i++) await invoice(`Small ${i}`, 100);
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("measures the shares and the insight against every client, not the ten shown", async () => {
    const dash = await getDashboardData("all");
    expect(dash.revenueByClient).toHaveLength(10);
    expect(dash.revenueByClient[0]).toMatchObject({
      displayName: "Big",
      share: 52.4,
    });
    expect(dash.revenueByClient[1].share).toBe(4.8);
    const insight = dash.insights.find((i) => i.id === "top-client");
    expect(insight?.percent).toEqual({ percent: 52.4 });
  });

  it("keeps the base when fewer clients are shown", () => {
    const rows = [{ total: 600 }, { total: 300 }, { total: -50 }];
    expect(withClientShares(rows, 1)).toEqual([{ total: 600, share: 66.7 }]);
  });
});
