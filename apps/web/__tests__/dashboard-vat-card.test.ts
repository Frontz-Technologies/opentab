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
import {
  expenseItems,
  expenses,
  invoiceItems,
  invoices,
  organisations,
  users,
} from "@opentab/db/schema";
import {
  setupToolDb,
  addContact,
  ctxFor,
  INVOICE_STATUS as S,
  ORG_A,
  type TestDb,
} from "./helpers/tool-catalogue-db";

const { dbHolder, sessionOrg } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  sessionOrg: {
    countryCode: "GR" as string | null,
    vatRegistered: true as boolean | null,
  },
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
      defaultCurrency: "EUR",
      ...sessionOrg,
    },
    role: "owner",
  }),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/lib/reports/cache", () => ({
  getCachedOrCompute: (_key: string, compute: () => unknown) => compute(),
}));
vi.mock("@/lib/reports", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/reports")>();
  return {
    ...real,
    getVatPosition: vi.fn(real.getVatPosition),
    resolveReclaimsVat: vi.fn(real.resolveReclaimsVat),
  };
});

import { getDashboardData } from "@/__tests__/helpers/report-actions";
import { getVatReport } from "@/__tests__/helpers/report-actions";
import { sql } from "drizzle-orm";
import { getVatPosition, resolveReclaimsVat } from "@/lib/reports";
import { loadVatCardData } from "@/lib/capabilities/areas/dashboard-vat-card";

// VAT by month (net = output minus input):
//   December 2026: sales 12            -> 12
//   June 2026:     sales 240, buy 24   -> 216
//   July 2026:     sales 50            -> 50
describe("the dashboard's VAT card", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  const toolCalls = () => vi.mocked(getVatPosition).mock.calls;
  const setOrg = (v: Partial<typeof organisations.$inferInsert>) =>
    db.update(organisations).set(v).where(eq(organisations.id, ORG_A));
  const at = (iso: string) =>
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${iso}T12:00:00Z`) });
  const card = async () =>
    (await getDashboardData("month")).insights.find(
      (i) => i.id === "vat-filing",
    );
  const vatNet = async (from: string, to: string) =>
    (await getVatReport(from, to)).netPayable;

  async function sale(date: string, tax: string, contactId: string) {
    const [inv] = await db
      .insert(invoices)
      .values({
        orgId: ORG_A,
        contactId,
        contactName: "C",
        invoiceNumber: `D-${date}`,
        issueDate: date,
        status: S.SENT,
        currencyCode: "EUR",
        exchangeRate: "1.000000",
        subtotal: "100.00",
        taxAmount: tax,
        total: (100 + Number(tax)).toFixed(2),
        balance: "0.00",
      })
      .returning();
    await db.insert(invoiceItems).values({
      invoiceId: inv.id,
      sortOrder: 0,
      name: "Line",
      quantity: "1",
      unitPrice: "100.00",
      taxRate: "24.00",
      taxAmount: tax,
      lineTotal: (100 + Number(tax)).toFixed(2),
    });
  }
  async function purchase(date: string, tax: string) {
    const [e] = await db
      .insert(expenses)
      .values({
        orgId: ORG_A,
        expenseNumber: `E-${date}`,
        expenseDate: date,
        subtotal: "100.00",
        taxAmount: tax,
        total: (100 + Number(tax)).toFixed(2),
      })
      .returning();
    await db.insert(expenseItems).values({
      expenseId: e.id,
      name: "Item",
      unitPrice: "100.00",
      taxRate: "24.00",
      taxAmount: tax,
      lineTotal: (100 + Number(tax)).toFixed(2),
    });
  }

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    dbHolder.current = db;
    await setOrg({ countryCode: "GR", vatRegistered: true });
    await db
      .insert(users)
      .values({ id: "u1", email: "u@example.test", name: "U" });
    const contactId = await addContact(db, ORG_A, "C");
    await sale("2026-12-10", "12.00", contactId);
    await sale("2026-06-10", "240.00", contactId);
    await purchase("2026-06-12", "24.00");
    await sale("2026-07-03", "50.00", contactId);
  }, 60_000);
  afterAll(async () => {
    vi.useRealTimers();
    await teardown();
  });
  afterEach(async () => {
    vi.mocked(getVatPosition).mockClear();
    vi.mocked(resolveReclaimsVat).mockClear();
    await db.update(users).set({ timezone: "UTC" }).where(eq(users.id, "u1"));
    sessionOrg.countryCode = "GR";
    sessionOrg.vatRegistered = true;
    await setOrg({ countryCode: "GR", vatRegistered: true, taxSettings: null });
  });

  it("is monthly when the period is not set, and equals the VAT report", async () => {
    at("2026-07-15");
    const c = await card();
    expect(c?.titleKey).toBe("vatPayableTitle");
    expect(c?.values).toMatchObject({
      kind: "month",
      month: "July",
      previousMonth: "June",
      days: 16,
    });
    expect(c?.money?.amount.amount).toBe(
      await vatNet("2026-07-01", "2026-07-31"),
    );
    expect(c?.money?.previousAmount.amount).toBe(
      await vatNet("2026-06-01", "2026-06-30"),
    );
    expect(c?.money?.amount.amount).toBe(50);
    expect(c?.money?.previousAmount.amount).toBe(216);
  });

  it("names the quarter for a quarterly organisation", async () => {
    await setOrg({ taxSettings: { vatPeriod: "quarterly" } });
    at("2026-07-15");
    const c = await card();
    expect(c?.values).toMatchObject({
      kind: "quarter",
      quarter: 3,
      year: 2026,
      previousQuarter: 2,
    });
    expect(c?.money?.amount.amount).toBe(
      await vatNet("2026-07-01", "2026-09-30"),
    );
    expect(c?.money?.previousAmount.amount).toBe(
      await vatNet("2026-04-01", "2026-06-30"),
    );
  });

  it("says the period ends today on its last day", async () => {
    at("2026-07-31");
    expect((await card())?.values).toMatchObject({ days: 0 });
    at("2026-07-30");
    expect((await card())?.values).toMatchObject({ days: 1 });
  });

  it("shows December in January, across the year boundary", async () => {
    at("2027-01-05");
    const c = await card();
    expect(c?.values).toMatchObject({
      month: "January",
      year: 2027,
      previousMonth: "December",
      previousYear: 2026,
    });
    expect(c?.money?.amount.amount).toBe(0);
    expect(c?.money?.previousAmount.amount).toBe(12);
  });

  it("is absent when both periods are zero", async () => {
    at("2027-03-15");
    expect(await card()).toBeUndefined();
  });

  it("reads the user's date: 23:30 UTC on 31 July is August in Athens, still July in Los Angeles", async () => {
    await db
      .update(users)
      .set({ timezone: "Europe/Athens" })
      .where(eq(users.id, "u1"));
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-07-31T23:30:00Z"),
    });
    expect((await card())?.values).toMatchObject({
      month: "August",
      previousMonth: "July",
    });
    vi.setSystemTime(new Date("2026-07-31T23:30:00Z"));
    await db
      .update(users)
      .set({ timezone: "America/Los_Angeles" })
      .where(eq(users.id, "u1"));
    expect((await card())?.values).toMatchObject({ month: "July", days: 0 });
  });

  it("asks whether the business reclaims VAT once, for the whole dashboard", async () => {
    await setOrg({ vatRegistered: null });
    at("2026-07-15");
    await getDashboardData("month");
    expect(toolCalls()).toHaveLength(2);
    expect(resolveReclaimsVat).toHaveBeenCalledTimes(1);
  });

  it("runs nothing for an organisation that is not registered", async () => {
    await setOrg({ vatRegistered: false });
    sessionOrg.vatRegistered = false;
    at("2026-07-15");
    expect(await card()).toBeUndefined();
    expect(toolCalls()).toHaveLength(0);
  });

  it("runs nothing for a country without a VAT report", async () => {
    sessionOrg.countryCode = "DE";
    at("2026-07-15");
    expect(await card()).toBeUndefined();
    expect(toolCalls()).toHaveLength(0);
  });

  it("leaves the card out, and every other card working, when the VAT query fails in SQL", async () => {
    // A real statement error: it aborts the transaction unless it ran in a
    // savepoint of its own.
    vi.mocked(getVatPosition).mockImplementationOnce(((
      ...args: Parameters<typeof getVatPosition>
    ) =>
      (args[4] as { execute: (q: unknown) => Promise<unknown> }).execute(
        sql`select 1/0`,
      )) as typeof getVatPosition);
    at("2026-07-15");
    const data = await getDashboardData("month");
    expect(data.insights.find((i) => i.id === "vat-filing")).toBeUndefined();
    expect(data.revenue.unavailable).toBeFalsy();
    expect(data.revenue.value).toBeGreaterThan(0);
    expect(data.expenses.unavailable).toBeFalsy();
    expect(data.outstanding.unavailable).toBeFalsy();
  });

  it.each([
    ["en", "July", "June"],
    ["el", "Ιουλίου", "Ιούνιος"],
    ["es", "julio", "Junio"],
  ])(
    "names the months in %s: inside a sentence and at the start of one",
    async (locale, inSentence, atStart) => {
      const base = ctxFor(db, ORG_A);
      const ctx = { ...base, org: { ...base.org, locale } };
      const data = await loadVatCardData(ctx, {
        vatRegistered: true,
        countryCode: "GR",
      });
      expect(data?.current.month).toBe(inSentence);
      expect(data?.previous.monthHead).toBe(atStart);
    },
  );
});
