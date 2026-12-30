import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { toScenario } from "@/lib/capabilities/areas/insights/tax-set-aside-maths";
import { expenses, organisations, EXPENSE_SOURCE } from "@opentab/db/schema";
import { SALE } from "./helpers/sale-rows";
import type { SaleStatus } from "./helpers/sale-rows";
import {
  setupToolDb,
  ctxFor,
  addContact,
  addCreditNote,
  addInvoice,
  ORG_A,
  ORG_B,
  type TestDb,
} from "./helpers/tool-catalogue-db";

// The P&L page action reads the global db and the session; both are pointed
// at the same PGlite database the tool reads through its context.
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
    org: { id: "11111111-1111-4111-8111-111111111111", countryCode: "GR" },
    role: "owner",
  }),
}));

import { getPnlReport } from "@/__tests__/helpers/report-actions";
import type { TaxProjectionResult } from "@opentab/country-kit";
import { getCountryProvider } from "@/lib/country";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";
import { CAVEAT_TEXT } from "@/lib/capabilities/areas/insights/meta";
import { getTaxSetAside } from "@/lib/capabilities/areas/insights/get-tax-set-aside";
import { seedMailboxSync } from "./helpers/mailbox-sync";
import { runCatalogueTool } from "./helpers/tool-catalogue-db";
import { buildTaxWidget } from "@/lib/dashboard-widgets/build";
import {
  annualise,
  dayOfYear,
} from "@/lib/capabilities/areas/insights/tax-set-aside-maths";

const ORG_C = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-03-14T12:00:00Z";
const STATEMENT_START = "Rough planning estimate, not tax advice.";

// Today 2026-03-14 is day 73 of 365, so the year is 5x the year to date. Greek 2026
// brackets: 9% to 10,000, 20% to 20,000, 26% to 30,000, 34% to 40,000, 39% to
// 60,000, 44% above. EFKA monthly: category 3 370.63, category 6 685.87; year to
// date counts months begun (March is the third), full year 12.
//
// Org A (freelancer, category 3, not first year, VAT reclaimed):
//   revenue, no VAT: 4,500 (01-10) + 2,000 (03-10) - credit note 500 (02-01)
//     = 6,000. Not counted: draft 1,000, 2025-12-31 9,999, 2026-03-15 7,777.
//   expenses, no VAT: 1,500 (01-20) + 900 (03-14) = 2,400. Not counted:
//     2025-12-31 and 2026-03-15. Profit 3,600.
//   Year to date: tax 3,600 x 9% = 324.00. EFKA 370.63 x 3 = 1,111.89.
//     advance 324 x 55% = 178.20. set aside 324 + 178.20 + 1,111.89 = 1,614.09.
//   Full year: revenue 30,000, expenses 12,000, profit 18,000.
//     tax 10,000 x 9% + 8,000 x 20% = 900 + 1,600 = 2,500. advance 2,500 x 55%
//     = 1,375. set aside 2,500 + 1,375 + 4,447.56 (370.63 x 12) = 8,322.56.
//
// Org C (freelancer, category 6, first year, born 1990-05-05):
//   revenue 12,000, expenses 3,000, profit 9,000.
//   Year to date: tax 9,000 x 9% = 810. EFKA 685.87 x 3 = 2,057.61. advance
//     810 x 27.5% = 222.75 (first year halves the 55%).
//     set aside 810 + 222.75 + 2,057.61 = 3,090.36.
//   Full year: revenue 60,000, expenses 15,000, profit 45,000.
//     tax 900 + 10,000 x 20% + 10,000 x 26% + 10,000 x 34% + 5,000 x 39%
//       = 900 + 2,000 + 2,600 + 3,400 + 1,950 = 10,850.
//     advance 10,850 x 27.5% = 2,983.75.
//     set aside 10,850 + 2,983.75 + 8,230.44 (685.87 x 12) = 22,064.19.
describe("get_tax_set_aside", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  let n = 0;
  const withOrg = <C extends { org: object }>(ctx: C, org: object): C => ({
    ...ctx,
    org: { ...ctx.org, ...org },
  });
  const run = (
    org = ORG_A,
    now = NOW,
    override: Record<string, unknown> = {},
    timeZone = "UTC",
  ) =>
    runCatalogueTool(
      "get_tax_set_aside",
      withOrg(ctxFor(db, org, now, timeZone), override),
      {},
    ) as Promise<Record<string, any>>;

  const newOrg = async (
    id: string,
    taxSettings: Record<string, unknown> | null,
  ) => {
    await db.insert(organisations).values({
      id,
      name: `Org ${id.slice(0, 2)}`,
      slug: `org-${id.slice(0, 2)}`,
      defaultCurrency: "EUR",
      countryCode: "GR",
      vatRegistered: true,
      taxSettings,
    });
  };
  const addExpense = (
    orgId: string,
    date: string,
    total: string,
    tax: string,
  ) => {
    n += 1;
    return db.insert(expenses).values({
      orgId,
      expenseNumber: `TX-${n}`,
      expenseDate: date,
      subtotal: (Number(total) - Number(tax)).toFixed(2),
      taxAmount: tax,
      total,
      source: EXPENSE_SOURCE.MANUAL,
    });
  };

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    dbHolder.current = db;
    await db
      .update(organisations)
      .set({
        countryCode: "GR",
        vatRegistered: true,
        taxSettings: {
          entityType: "freelancer",
          efkaCategory: 3,
        },
      })
      .where(eq(organisations.id, ORG_A));
    await newOrg(ORG_C, {
      entityType: "freelancer",
      efkaCategory: 6,
      businessStartYear: 2026,
      ownerBirthDate: "1990-05-05",
    });

    const a = await addContact(db, ORG_A, "Client A");
    const inv = (
      date: string,
      status: SaleStatus,
      total: string,
      tax: string,
    ) =>
      addInvoice(db, {
        orgId: ORG_A,
        contactId: a,
        issueDate: date,
        status,
        total,
        taxAmount: tax,
        subtotal: (Number(total) - Number(tax)).toFixed(2),
      });
    await inv("2026-01-10", SALE.SENT, "5580.00", "1080.00");
    await inv("2026-03-10", SALE.PAID, "2480.00", "480.00");
    await addCreditNote(db, {
      orgId: ORG_A,
      contactId: a,
      issueDate: "2026-02-01",
      status: SALE.PUBLISHED,
      total: "620.00",
      taxAmount: "120.00",
    });
    await inv("2026-02-02", SALE.DRAFT, "1240.00", "240.00");
    await inv("2025-12-31", SALE.SENT, "12399.00", "2400.00");
    await inv("2026-03-15", SALE.SENT, "9643.48", "1866.48");
    await addExpense(ORG_A, "2026-01-20", "1860.00", "360.00");
    await addExpense(ORG_A, "2026-03-14", "1116.00", "216.00");
    await addExpense(ORG_A, "2025-12-31", "620.00", "120.00");
    await addExpense(ORG_A, "2026-03-15", "620.00", "120.00");

    const c = await addContact(db, ORG_C, "Client C");
    await addInvoice(db, {
      orgId: ORG_C,
      contactId: c,
      issueDate: "2026-02-02",
      status: SALE.SENT,
      total: "14880.00",
      taxAmount: "2880.00",
      subtotal: "12000.00",
    });
    await addExpense(ORG_C, "2026-01-05", "3720.00", "720.00");

    // Organisation B has other sales and no tax settings.
    const b = await addContact(db, ORG_B, "Client B");
    await addInvoice(db, {
      orgId: ORG_B,
      contactId: b,
      issueDate: "2026-02-01",
      status: SALE.SENT,
      total: "777.00",
    });
    await addExpense(ORG_B, "2026-02-02", "333.00", "0.00");
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("year to date equals the P&L page for 1 January to today", async () => {
    const out = await run();
    const pnl = await getPnlReport("2026-01-01", "2026-03-14");
    expect(out.yearToDate).toEqual({
      from: "2026-01-01",
      to: "2026-03-14",
      revenue: 6000,
      expenses: 2400,
      profit: 3600,
      invoiceCount: 2,
      expenseCount: 2,
    });
    expect(out.yearToDate.revenue).toBe(pnl.revenue.total);
    expect(out.yearToDate.expenses).toBe(pnl.expenses.total);
    expect(out.yearToDate.profit).toBe(pnl.netProfit);
  });

  it("works the year to date tax out by hand (profit 3,600)", async () => {
    const out = await run();
    expect(out.status).toBe("ok");
    expect(out.scenarios.yearToDate).toEqual({
      revenue: 6000,
      expenses: 2400,
      taxableIncome: 3600,
      incomeTaxForYear: 324,
      brackets: [{ from: 0, to: 10000, rate: 0.09, tax: 324 }],
      efkaForYear: 1111.89,
      efkaMonths: 3,
      efkaMonthly: 370.63,
      advanceDueNextYear: 178.2,
      setAsideNow: 1614.09,
    });
  });

  it("scales a profit of 18,000 over the year: tax 2,500", async () => {
    const out = await run();
    expect(out.scenarios.annualisedUnavailable).toBeNull();
    expect(out.scenarios.annualised).toEqual({
      revenue: 30000,
      expenses: 12000,
      taxableIncome: 18000,
      incomeTaxForYear: 2500,
      brackets: [
        { from: 0, to: 10000, rate: 0.09, tax: 900 },
        { from: 10001, to: 20000, rate: 0.2, tax: 1600 },
      ],
      efkaForYear: 4447.56,
      efkaMonths: 12,
      efkaMonthly: 370.63,
      advanceDueNextYear: 1375,
      setAsideNow: 8322.56,
    });
  });

  it("scales a profit of 45,000 over the year: tax 10,850", async () => {
    const out = await run(ORG_C);
    expect(out.yearToDate.profit).toBe(9000);
    expect(out.scenarios.yearToDate).toMatchObject({
      taxableIncome: 9000,
      incomeTaxForYear: 810,
      efkaForYear: 2057.61,
      efkaMonths: 3,
      efkaMonthly: 685.87,
      advanceDueNextYear: 222.75,
      setAsideNow: 3090.36,
    });
    expect(out.scenarios.annualised).toEqual({
      revenue: 60000,
      expenses: 15000,
      taxableIncome: 45000,
      incomeTaxForYear: 10850,
      brackets: [
        { from: 0, to: 10000, rate: 0.09, tax: 900 },
        { from: 10001, to: 20000, rate: 0.2, tax: 2000 },
        { from: 20001, to: 30000, rate: 0.26, tax: 2600 },
        { from: 30001, to: 40000, rate: 0.34, tax: 3400 },
        { from: 40001, to: 60000, rate: 0.39, tax: 1950 },
      ],
      efkaForYear: 8230.44,
      efkaMonths: 12,
      efkaMonthly: 685.87,
      advanceDueNextYear: 2983.75,
      setAsideNow: 22064.19,
    });
  });

  it("matches the app's own calculator for the same input", async () => {
    const out = await run(ORG_C);
    const direct = getCountryProvider("GR").calculateTax!({
      annualRevenue: 60000,
      deductibleExpenses: 15000,
      entityType: "freelancer",
      efkaCategory: 6,
      businessStartYear: 2026,
      taxYear: 2026,
    }) as TaxProjectionResult;
    expect(out.scenarios.annualised.incomeTaxForYear).toBe(direct.incomeTax);
    expect(out.scenarios.annualised.efkaForYear).toBe(direct.efkaAnnual);
    expect(out.scenarios.annualised.advanceDueNextYear).toBe(
      direct.taxPrepayment,
    );
  });

  it("never returns the birth date and always says it is an estimate", async () => {
    const out = await run(ORG_C);
    expect(JSON.stringify(out)).not.toMatch(/1990|birth/i);
    expect(out.isEstimate).toBe(true);
    expect(out.statement.startsWith(STATEMENT_START)).toBe(true);
    expect(out.rules).toEqual({
      year: 2026,
      fallback: false,
      reviewStatus: "unreviewed",
      reviewedOn: null,
    });
  });

  it("lists every assumption as a caveat", async () => {
    const codes = (await run()).meta.caveats.map(
      (c: { code: string }) => c.code,
    );
    expect(codes).toEqual(
      expect.arrayContaining([
        "tax_freelancer_only",
        "tax_rules_unreviewed",
        "tax_income_basis",
        "tax_expenses_all",
        "tax_efka_not_deducted",
        "tax_youth_relief_not_applied",
        "tax_no_allowances",
        "tax_withheld_not_offset",
        "tax_annualised_straight_line",
        "tax_set_aside_not_tracked",
        "tax_minimum_income_not_modelled",
        "tax_contributions_double_counted",
        "supplier_credit_notes_partial",
        "no_connectors",
      ]),
    );
  });

  it("words the EFKA caveat by months counted, not by 12, in every language", () => {
    const texts = [
      CAVEAT_TEXT.tax_efka_not_deducted,
      en.ai.tool.card.caveat.tax_efka_not_deducted,
      el.ai.tool.card.caveat.tax_efka_not_deducted,
      es.ai.tool.card.caveat.tax_efka_not_deducted,
      en.settings.efkaCategoryHelp,
      el.settings.efkaCategoryHelp,
      es.settings.efkaCategoryHelp,
    ];
    for (const text of texts)
      expect(text).not.toMatch(/times 12|επί 12|por 12/);
  });

  it("rounds every amount it returns to cents", () => {
    const s = toScenario(
      {
        taxableIncome: 40000.130000000005,
        incomeTax: 10850.004999999999,
        efkaAnnual: 2640.9600000000005,
        taxPrepayment: 5967.502,
        bracketBreakdown: [
          { from: 0, to: 10000, rate: 9, taxAmount: 900.0000000000001 },
        ],
      } as never,
      50000.1,
      9999.97,
      12,
    );
    const cents = (n: number) => Math.round(n * 100) / 100;
    for (const n of [
      s.taxableIncome,
      s.incomeTaxForYear,
      s.efkaForYear,
      s.efkaMonthly,
      s.advanceDueNextYear,
      s.setAsideNow,
      s.brackets[0].tax,
    ]) {
      expect(n).toBe(cents(n));
    }
    expect(s.taxableIncome).toBe(40000.13);
    // The total is the sum of its three lines, in cents.
    expect(s.setAsideNow).toBe(
      cents(s.incomeTaxForYear + s.advanceDueNextYear + s.efkaForYear),
    );
  });

  describe("statuses without a tax amount", () => {
    const noAmounts = (out: Record<string, any>) => {
      expect(out.scenarios).toBeNull();
      expect(out.isEstimate).toBe(true);
      expect(out.statement.startsWith(STATEMENT_START)).toBe(true);
      expect(out.note).toEqual(expect.any(String));
    };

    it("names the missing settings and keeps the year to date", async () => {
      const out = await run(ORG_B);
      expect(out.status).toBe("needs_settings");
      expect(out.missingSettings).toEqual(["entityType", "efkaCategory"]);
      expect(out.yearToDate.revenue).toBe(777);
      expect(out.yearToDate.expenses).toBe(333);
      noAmounts(out);
    });

    it("asks only for what is missing", async () => {
      const id = "44444444-4444-4444-8444-444444444444";
      await newOrg(id, { entityType: "freelancer" });
      const out = await run(id);
      expect(out.status).toBe("needs_settings");
      expect(out.missingSettings).toEqual(["efkaCategory"]);
    });

    it("reads a malformed stored value as not set", async () => {
      const id = "55555555-5555-4555-8555-555555555555";
      await newOrg(id, { entityType: "freelancer", efkaCategory: 9 });
      const out = await run(id);
      expect(out.status).toBe("needs_settings");
      expect(out.missingSettings).toEqual(["efkaCategory"]);
    });

    it("refuses a company type", async () => {
      const id = "66666666-6666-4666-8666-666666666666";
      await newOrg(id, { entityType: "ike", efkaCategory: 3 });
      const out = await run(id);
      expect(out.status).toBe("entity_not_supported");
      noAmounts(out);
      // A company type wins over a missing EFKA category.
      const other = "abababab-abab-4bab-8bab-abababababab";
      await newOrg(other, { entityType: "ae" });
      expect((await run(other)).status).toBe("entity_not_supported");
      expect(out.note).toContain("partnerships");
    });

    it.each(["oe", "ee"])(
      "gives a %s the partnership figures and one partnership caveat",
      async (entityType) => {
        const id =
          entityType === "oe"
            ? "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
            : "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
        await newOrg(id, { entityType, efkaCategory: 3 });
        const client = await addContact(db, id, `Client ${entityType}`);
        await addInvoice(db, {
          orgId: id,
          contactId: client,
          issueDate: "2026-02-01",
          status: SALE.SENT,
          total: "40000.00",
        });
        const out = await run(id);
        expect(out.status).toBe("ok");
        const ytd = out.scenarios.yearToDate;
        // 40,000 x 22% = 8,800. Advance 8,800 x 80% = 7,040. EFKA of one
        // partner, category 3: 370.63 x 3 months = 1,111.89.
        expect(ytd.incomeTaxForYear).toBe(8800);
        expect(ytd.advanceDueNextYear).toBe(7040);
        expect(ytd.efkaForYear).toBe(1111.89);
        expect(ytd.setAsideNow).toBe(16951.89);
        const codes = out.meta.caveats.map((c: { code: string }) => c.code);
        expect(codes).toContain("tax_partnership_estimate");
        expect(codes).not.toContain("tax_first_year_advance_halved");
        expect(codes).not.toContain("tax_freelancer_only");
        expect(codes).not.toContain("tax_youth_relief_not_applied");
        expect(codes).not.toContain("tax_minimum_income_not_modelled");
      },
    );

    it("keeps the partnership caveat in en, el and es", () => {
      for (const m of [en, el, es]) {
        expect(
          (m.ai.tool.card.caveat as Record<string, string>)
            .tax_partnership_estimate,
        ).toBeTruthy();
      }
      expect(CAVEAT_TEXT.tax_partnership_estimate).toContain("22%");
    });

    it("pins the unreviewed wording until an accountant has reviewed", () => {
      // The statement and the tax_rules_unreviewed caveat say "unreviewed".
      // Whoever sets reviewedOn must change that text and this test.
      expect(getCountryProvider("GR").taxRules?.reviewedOn).toBeNull();
    });

    it("refuses a year before the earliest rules", async () => {
      const old = await run(ORG_A, "2025-12-31T12:00:00Z");
      expect(old.status).toBe("rules_not_available");
      expect(old.taxYear).toBe(2025);
      expect(old.rules.fallback).toBe(false);
      noAmounts(old);
    });

    it("gives no figure and names the table when the tax table is missing", async () => {
      const provider = getCountryProvider("GR");
      const spy = vi.spyOn(provider, "missingTaxTable").mockReturnValue({
        table: "gr.income_tax",
        year: 2026,
      });
      try {
        const out = await run(ORG_C);
        expect(out.status).toBe("rules_not_available");
        expect(out.note).toBe(
          "No gr.income_tax tax table for 2026. No tax amount is given.",
        );
        noAmounts(out);
      } finally {
        spy.mockRestore();
      }
    });

    it("gives no figure when the calculator returns the typed missing-table result", async () => {
      const provider = getCountryProvider("GR");
      const hook = provider.missingTaxTable;
      const calc = vi.spyOn(provider, "calculateTax").mockReturnValue({
        error: "tax_table_missing",
        table: "gr.advance",
        year: 2026,
      });
      provider.missingTaxTable = undefined;
      try {
        const out = await run(ORG_C);
        expect(out.status).toBe("rules_not_available");
        expect(out.note).toBe(
          "No gr.advance tax table for 2026. No tax amount is given.",
        );
        noAmounts(out);
      } finally {
        provider.missingTaxTable = hook;
        calc.mockRestore();
      }
    });

    it("refuses a currency other than euro", async () => {
      const out = await run(ORG_A, NOW, { baseCurrency: "USD" });
      expect(out.status).toBe("currency_not_supported");
      noAmounts(out);
    });

    it("refuses a country without a tax estimate", async () => {
      const out = await run(ORG_A, NOW, { countryCode: null });
      expect(out.status).toBe("unsupported_country");
      noAmounts(out);
    });
  });

  describe("a year after the latest rules", () => {
    it("uses the latest rules on 2 January 2027 and says so", async () => {
      const out = await run(ORG_A, "2027-01-02T12:00:00Z");
      expect(out.status).toBe("ok");
      expect(out.taxYear).toBe(2027);
      expect(out.rules.year).toBe(2026);
      expect(out.rules.fallback).toBe(true);
      expect(out.yearToDate.from).toBe("2027-01-01");
      expect(out.scenarios.yearToDate.efkaMonths).toBe(1);
      expect(out.scenarios.yearToDate.efkaForYear).toBe(370.63);
      const codes = out.meta.caveats.map((c: { code: string }) => c.code);
      expect(codes).toContain("tax_rules_prior_year");
    });

    it("the dashboard widget names the rules year only when it is a fallback", async () => {
      // Same tool output feeds the widget, so it and the assistant share one year rule.
      expect(
        buildTaxWidget(await run(ORG_A, "2027-01-02T12:00:00Z")),
      ).toMatchObject({ state: "ok", fallbackYear: 2026 });
      expect(buildTaxWidget(await run(ORG_A, NOW))).toMatchObject({
        state: "ok",
        fallbackYear: null,
      });
    });

    it("tells the model to name the rules year, after the status rules", () => {
      const d = getTaxSetAside.description;
      expect(d).toContain("If rules.fallback is true");
      expect(d.indexOf("If rules.fallback")).toBeGreaterThan(
        d.indexOf("Only status ok has tax amounts"),
      );
    });

    it("uses the 50% advance rate in tax year 2027", async () => {
      const id = "88888888-8888-4888-8888-888888888888";
      await newOrg(id, { entityType: "freelancer", efkaCategory: 1 });
      const client = await addContact(db, id, "Client 8");
      await addInvoice(db, {
        orgId: id,
        contactId: client,
        issueDate: "2027-03-01",
        status: SALE.SENT,
        total: "6000.00",
      });
      // Tax on 6,000: 6,000 x 9% = 540. Advance 540 x 50% = 270 (2026: 297).
      const out = await run(id, "2027-12-31T12:00:00Z");
      expect(out.taxYear).toBe(2027);
      expect(out.scenarios.yearToDate.incomeTaxForYear).toBe(540);
      expect(out.scenarios.yearToDate.advanceDueNextYear).toBe(270);
      // 540 + 270 + 260.77 x 12 (3,129.24) = 3,939.24
      expect(out.scenarios.yearToDate.setAsideNow).toBe(3939.24);
    });

    it("does not flag the fallback in the rules year", async () => {
      const out = await run();
      expect(out.rules.fallback).toBe(false);
      const codes = out.meta.caveats.map((c: { code: string }) => c.code);
      expect(codes).not.toContain("tax_rules_prior_year");
    });

    it("fits a first-year business, the fallback and both sync caveats in the cap", async () => {
      const id = "dededede-dede-4ede-8ede-dededededede";
      await newOrg(id, {
        entityType: "freelancer",
        efkaCategory: 1,
        businessStartYear: 2027,
      });
      await seedMailboxSync(db, id, { lastError: "failed" });
      const out = await run(id, "2027-01-02T12:00:00Z");
      const codes = out.meta.caveats.map((c: { code: string }) => c.code);
      expect(codes).toEqual(
        expect.arrayContaining([
          "tax_rules_prior_year",
          "tax_first_year_advance_halved",
          "never_synced",
          "sync_error",
        ]),
      );
      expect(codes.length).toBeLessThanOrEqual(16);
    });

    it("takes the year from the user's own today", async () => {
      // 12:00 UTC on 31 December is already 1 January in Auckland.
      const utc = await run(ORG_A, "2026-12-31T12:00:00Z");
      const nz = await run(
        ORG_A,
        "2026-12-31T12:00:00Z",
        {},
        "Pacific/Auckland",
      );
      expect(utc.rules.fallback).toBe(false);
      expect(nz.status).toBe("ok");
      expect(nz.taxYear).toBe(2027);
      expect(nz.rules.fallback).toBe(true);
    });

    it("fits the fallback and both sync caveats in the caveat cap", async () => {
      const id = "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd";
      await newOrg(id, { entityType: "freelancer", efkaCategory: 1 });
      // A sync row counts only while its mailbox account exists.
      await seedMailboxSync(db, id, { lastError: "failed" });
      const out = await run(id, "2027-01-02T12:00:00Z");
      const codes = out.meta.caveats.map((c: { code: string }) => c.code);
      expect(codes).toEqual(
        expect.arrayContaining([
          "tax_rules_prior_year",
          "never_synced",
          "sync_error",
        ]),
      );
      // The longest list: 15 estimate caveats (with the start-year one) and two sync ones.
      expect(codes).toHaveLength(17);
      expect(codes).toContain("tax_start_year_not_set");
      expect(codes.length).toBeLessThanOrEqual(20);
    });
  });

  describe("first-year and minimum-income caveats", () => {
    const codesOf = (out: Record<string, any>) =>
      out.meta.caveats.map((c: { code: string }) => c.code);

    it("says the advance is halved for a first-year business, not the minimum income", async () => {
      const codes = codesOf(await run(ORG_C));
      expect(codes).toContain("tax_first_year_advance_halved");
      expect(codes).not.toContain("tax_minimum_income_not_modelled");
    });

    it("shows the halved-advance caveat for a partnership in its first three years, from the calculator", async () => {
      const id = "f0f0f0f0-f0f0-40f0-80f0-f0f0f0f0f0f0";
      await newOrg(id, {
        entityType: "oe",
        efkaCategory: 3,
        businessStartYear: 2024,
      });
      const client = await addContact(db, id, "Client oe 3y");
      await addInvoice(db, {
        orgId: id,
        contactId: client,
        issueDate: "2026-02-01",
        status: SALE.SENT,
        total: "40000.00",
      });
      const out = await run(id);
      // 40,000 x 22% = 8,800. Advance 8,800 x 80% x 50% = 3,520 (2024 + 2 = 2026 is year 3).
      expect(out.scenarios.yearToDate.advanceDueNextYear).toBe(3520);
      expect(codesOf(out)).toContain("tax_first_year_advance_halved");
      expect(out.settings).toMatchObject({ businessStartYear: 2024 });
    });

    it("shows no caveat and the full advance in year 4, or after a conversion or merger", async () => {
      for (const [id, settings] of [
        ["f1f1f1f1-f1f1-41f1-81f1-f1f1f1f1f1f1", { businessStartYear: 2023 }],
        [
          "f2f2f2f2-f2f2-42f2-82f2-f2f2f2f2f2f2",
          { businessStartYear: 2026, formedByConversionOrMerger: true },
        ],
      ] as const) {
        await newOrg(id, { entityType: "oe", efkaCategory: 3, ...settings });
        const client = await addContact(db, id, `Client ${id}`);
        await addInvoice(db, {
          orgId: id,
          contactId: client,
          issueDate: "2026-02-01",
          status: SALE.SENT,
          total: "40000.00",
        });
        const out = await run(id);
        // Advance 8,800 x 80% = 7,040, not halved.
        expect(out.scenarios.yearToDate.advanceDueNextYear).toBe(7040);
        expect(codesOf(out)).not.toContain("tax_first_year_advance_halved");
      }
    });

    it("says the full advance is assumed when no start year is set, for every entity type", async () => {
      for (const [id, entityType] of [
        ["a1a1a1a1-a1a1-41a1-81a1-a1a1a1a1a1a1", "freelancer"],
        ["a2a2a2a2-a2a2-42a2-82a2-a2a2a2a2a2a2", "oe"],
        ["a3a3a3a3-a3a3-43a3-83a3-a3a3a3a3a3a3", "ee"],
      ] as const) {
        await newOrg(id, { entityType, efkaCategory: 3 });
        const codes = codesOf(await run(id));
        expect(codes).toContain("tax_start_year_not_set");
        expect(codes).not.toContain("tax_first_year_advance_halved");
      }
      // With a start year set, the unset caveat is gone.
      expect(codesOf(await run(ORG_C))).not.toContain("tax_start_year_not_set");
    });

    it("gives no start-year caveat to a company or partnership formed by conversion or merger, but does to a freelancer", async () => {
      for (const [id, entityType, expected] of [
        ["a5a5a5a5-a5a5-45a5-85a5-a5a5a5a5a5a5", "oe", false],
        ["a6a6a6a6-a6a6-46a6-86a6-a6a6a6a6a6a6", "freelancer", true],
      ] as const) {
        await newOrg(id, {
          entityType,
          efkaCategory: 3,
          formedByConversionOrMerger: true,
        });
        expect(codesOf(await run(id)).includes("tax_start_year_not_set")).toBe(
          expected,
        );
      }
    });

    it("the pinned tax widget gets the flag from the real result", async () => {
      const id = "a7a7a7a7-a7a7-47a7-87a7-a7a7a7a7a7a7";
      await newOrg(id, { entityType: "freelancer", efkaCategory: 3 });
      expect(buildTaxWidget(await run(id))).toMatchObject({
        state: "ok",
        startYearMissing: true,
      });
      expect(buildTaxWidget(await run(ORG_C))).toMatchObject({
        startYearMissing: false,
      });
    });

    it("an organisation that saved the removed first-year answer is told the year is not set", async () => {
      const id = "a4a4a4a4-a4a4-44a4-84a4-a4a4a4a4a4a4";
      await newOrg(id, {
        entityType: "freelancer",
        efkaCategory: 3,
        isFirstYear: true,
      });
      const out = await run(id);
      expect(codesOf(out)).toContain("tax_start_year_not_set");
      expect(out.settings.businessStartYear).toBeNull();
    });

    it("keeps the minimum-income caveat when it is not the first year", async () => {
      const codes = codesOf(await run());
      expect(codes).toContain("tax_minimum_income_not_modelled");
      expect(codes).not.toContain("tax_first_year_advance_halved");
    });

    it("says in the caveat that it applies from the 4th year", async () => {
      const out = await run();
      const text = out.meta.caveats.find(
        (c: { code: string }) => c.code === "tax_minimum_income_not_modelled",
      ).text;
      expect(text).toContain("4th year of activity");
      expect(text).toContain("real tax and advance can be higher");
    });
  });

  describe("EFKA months in the year to date", () => {
    const ytd = async (now: string, timeZone = "UTC") =>
      (await run(ORG_A, now, {}, timeZone)).scenarios;

    it("counts one month on 2 January and 12 on 31 December", async () => {
      // Category 3: 370.63 a month.
      const jan = await ytd("2026-01-02T12:00:00Z");
      expect(jan.yearToDate.efkaMonths).toBe(1);
      expect(jan.yearToDate.efkaForYear).toBe(370.63);
      expect(jan.yearToDate.setAsideNow).toBe(
        jan.yearToDate.incomeTaxForYear +
          jan.yearToDate.advanceDueNextYear +
          370.63,
      );
      const dec = await ytd("2026-12-31T12:00:00Z");
      expect(dec.yearToDate.efkaMonths).toBe(12);
      expect(dec.yearToDate.efkaForYear).toBe(4447.56);
    });

    it("keeps the full-year scenario at 12 months", async () => {
      const mar = await ytd("2026-03-20T12:00:00Z");
      expect(mar.yearToDate.efkaMonths).toBe(3);
      expect(mar.annualised.efkaMonths).toBe(12);
      expect(mar.annualised.efkaForYear).toBe(4447.56);
    });

    it("takes the month from the user's own today", async () => {
      // 12:00 UTC on 28 February is already 1 March in Auckland.
      const utc = await ytd("2026-02-28T12:00:00Z");
      const nz = await ytd("2026-02-28T12:00:00Z", "Pacific/Auckland");
      expect(utc.yearToDate.efkaMonths).toBe(2);
      expect(nz.yearToDate.efkaMonths).toBe(3);
    });
  });

  describe("full-year scenario", () => {
    it("is not given before day 60 and is given on day 60", async () => {
      const id = "77777777-7777-4777-8777-777777777777";
      await newOrg(id, { entityType: "freelancer", efkaCategory: 1 });
      // 2026-02-28 is day 59, 2026-03-01 is day 60.
      const early = await run(id, "2026-02-28T12:00:00Z");
      expect(early.scenarios.annualised).toBeNull();
      expect(early.scenarios.annualisedUnavailable).toBe("too_early_in_year");
      // February is the second month: 260.77 x 2 = 521.54.
      expect(early.scenarios.yearToDate.efkaMonths).toBe(2);
      expect(early.scenarios.yearToDate.setAsideNow).toBe(521.54);
      // 6,000 sold on day 60 scales to 6,000 x 365 / 60 = 36,500. Tax:
      // 900 + 2,000 + 2,600 + 6,500 x 34% (2,210) = 7,710. EFKA category 1
      // is 260.77 x 12 = 3,129.24. Advance 7,710 x 55% = 4,240.50.
      // Set aside 7,710 + 4,240.50 + 3,129.24 = 15,079.74.
      const client = await addContact(db, id, "Client 7");
      await addInvoice(db, {
        orgId: id,
        contactId: client,
        issueDate: "2026-03-01",
        status: SALE.SENT,
        total: "6000.00",
      });
      const day60 = await run(id, "2026-03-01T12:00:00Z");
      expect(day60.scenarios.annualisedUnavailable).toBeNull();
      expect(day60.scenarios.annualised.revenue).toBe(36500);
      expect(day60.scenarios.annualised.incomeTaxForYear).toBe(7710);
      expect(day60.scenarios.annualised.setAsideNow).toBe(15079.74);
    });

    it("counts days with the leap year", () => {
      expect(dayOfYear("2026-01-01")).toEqual({ day: 1, daysInYear: 365 });
      expect(dayOfYear("2026-12-31")).toEqual({ day: 365, daysInYear: 365 });
      expect(dayOfYear("2028-02-29")).toEqual({ day: 60, daysInYear: 366 });
      expect(dayOfYear("2028-12-31")).toEqual({ day: 366, daysInYear: 366 });
      // Day 61 of 366: 61 x 6 = 366.
      expect(annualise(1000, 61, 366)).toBe(6000);
      expect(annualise(6000, 73, 365)).toBe(30000);
    });
  });
});
