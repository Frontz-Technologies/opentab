import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  calculateGreekTax as calculate,
  getDefaultProjectionInput,
} from "../src/tax-calculator";
import { socialSecurityTable } from "../src";
import { taxTableFor } from "@opentab/country-kit";
import type {
  TaxProjectionInput,
  TaxProjectionResult,
} from "@opentab/country-kit";

const efka = taxTableFor(socialSecurityTable, 2026).values;
const GREEK_EFKA_2026 = efka;
const GREEK_EFKA_UNEMPLOYMENT_LEVY_MONTHLY = efka.unemploymentLevyMonthly;

/** The calculator, for years that have tables: the result, never the error. */
function calculateGreekTax(input: TaxProjectionInput): TaxProjectionResult {
  const result = calculate(input);
  if ("error" in result) throw new Error(result.error);
  return result;
}

function makeInput(
  overrides: Partial<TaxProjectionInput> = {},
): TaxProjectionInput {
  return {
    annualRevenue: 50000,
    deductibleExpenses: 0,
    entityType: "freelancer",
    efkaCategory: 1,
    ...overrides,
  };
}

describe("calculateGreekTax", () => {
  describe("freelancer progressive brackets", () => {
    it("calculates tax for 10000 income", () => {
      const result = calculateGreekTax(makeInput({ annualRevenue: 10000 }));
      expect(result.taxableIncome).toBe(10000);
      // 10000 * 0.09 = 900
      expect(result.incomeTax).toBe(900);
      expect(result.dividendTax).toBeNull();
    });

    it("calculates tax for 20000 income", () => {
      const result = calculateGreekTax(makeInput({ annualRevenue: 20000 }));
      // 10000 * 0.09 + 10000 * 0.20 = 900 + 2000 = 2900
      expect(result.incomeTax).toBe(2900);
    });

    it("calculates tax for 30000 income", () => {
      const result = calculateGreekTax(makeInput({ annualRevenue: 30000 }));
      // 900 + 2000 + 10000 * 0.26 = 900 + 2000 + 2600 = 5500
      expect(result.incomeTax).toBe(5500);
    });

    it("calculates tax for 40000 income", () => {
      const result = calculateGreekTax(makeInput({ annualRevenue: 40000 }));
      // 900 + 2000 + 2600 + 10000 * 0.34 = 5500 + 3400 = 8900
      expect(result.incomeTax).toBe(8900);
    });

    it("calculates tax for 50000 income", () => {
      const result = calculateGreekTax(makeInput({ annualRevenue: 50000 }));
      // 900 + 2000 + 2600 + 3400 + 10000 * 0.39 = 8900 + 3900 = 12800
      expect(result.incomeTax).toBe(12800);
    });

    it("calculates tax for 100000 income", () => {
      const result = calculateGreekTax(makeInput({ annualRevenue: 100000 }));
      // 900 + 2000 + 2600 + 3400 + 20000*0.39 + 40000*0.44 = 900+2000+2600+3400+7800+17600 = 34300
      expect(result.incomeTax).toBe(34300);
    });

    it("calculates zero income", () => {
      const result = calculateGreekTax(makeInput({ annualRevenue: 0 }));
      expect(result.taxableIncome).toBe(0);
      expect(result.incomeTax).toBe(0);
      expect(result.effectiveRate).toBe(0);
    });

    it("clamps negative taxable income to zero", () => {
      const result = calculateGreekTax(
        makeInput({
          annualRevenue: 5000,
          deductibleExpenses: 10000,
        }),
      );
      expect(result.taxableIncome).toBe(0);
      expect(result.incomeTax).toBe(0);
    });
  });

  describe("youth discount", () => {
    it("applies 0% for first two brackets when under 25", () => {
      const result = calculateGreekTax(
        makeInput({
          annualRevenue: 30000,
          birthDate: "2004-06-15",
        }),
      );
      // First two brackets at 0%: 0 + 0 + 10000*0.26 = 2600
      expect(result.incomeTax).toBe(2600);
    });

    it("applies 9% for second bracket when age 26-30", () => {
      const result = calculateGreekTax(
        makeInput({
          annualRevenue: 30000,
          birthDate: "1998-06-15",
        }),
      );
      // 10000*0.09 + 10000*0.09 + 10000*0.26 = 900 + 900 + 2600 = 4400
      expect(result.incomeTax).toBe(4400);
    });
  });

  // Characterisation (age 25 default is unconfirmed, see #352): these pass on the
  // code as it was before the bracket loop was split into helpers.
  describe("youth discount characterisation (fixed clock)", () => {
    // Age is measured at 31 Dec 2026. Mid-year birth dates avoid timezone
    // shifts when "YYYY-MM-DD" is parsed as UTC.
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const tax = (annualRevenue: number, birthDate?: string) =>
      calculateGreekTax(makeInput({ annualRevenue, birthDate }));

    it.each([
      ["age 24 gets 0% on the first two brackets", "2002-06-15", 2600],
      ["age 25 gets no youth discount (unconfirmed, #352)", "2001-06-15", 5500],
      ["age 26 gets 9% on the second bracket", "2000-06-15", 4400],
      ["age 30 gets 9% on the second bracket", "1996-06-15", 4400],
      ["age 31 gets no youth discount", "1995-06-15", 5500],
      ["unparseable birth date gets no discount", "not-a-date", 5500],
      ["missing birth date gets no discount", undefined, 5500],
    ])("30000 income: %s", (_name, birthDate, expected) => {
      expect(tax(30000, birthDate).incomeTax).toBe(expected);
    });

    it("age 25 gets no youth discount, same as no birth date", () => {
      const age25 = tax(30000, "2001-06-15");
      const none = tax(30000);
      expect(age25.incomeTax).toBe(none.incomeTax);
      expect(age25.bracketBreakdown).toEqual(none.bracketBreakdown);
    });

    it("crosses six brackets at 100000 income", () => {
      expect(tax(100000, "2002-06-15").incomeTax).toBe(31400);
      expect(tax(100000, "1998-06-15").incomeTax).toBe(33200);
      expect(tax(100000, "2001-06-15").incomeTax).toBe(34300);
      expect(tax(100000).incomeTax).toBe(34300);
    });

    it("applies the discount inside discounted brackets only", () => {
      expect(tax(15000, "1998-06-15").incomeTax).toBe(1350);
      expect(tax(15000, "2002-06-15").incomeTax).toBe(0);
    });

    it("reports the full breakdown for age 24 at 30000", () => {
      expect(tax(30000, "2002-06-15").bracketBreakdown).toEqual([
        { from: 0, to: 10000, rate: 0, taxAmount: 0 },
        { from: 10001, to: 20000, rate: 0, taxAmount: 0 },
        { from: 20001, to: 30000, rate: 0.26, taxAmount: 2600 },
      ]);
    });

    it("reports the full breakdown for age 28 at 30000", () => {
      expect(tax(30000, "1998-06-15").bracketBreakdown).toEqual([
        { from: 0, to: 10000, rate: 0.09, taxAmount: 900 },
        { from: 10001, to: 20000, rate: 0.09, taxAmount: 900 },
        { from: 20001, to: 30000, rate: 0.26, taxAmount: 2600 },
      ]);
    });

    it("reports the full breakdown at 100000 with the top bracket", () => {
      expect(tax(100000).bracketBreakdown).toEqual([
        { from: 0, to: 10000, rate: 0.09, taxAmount: 900 },
        { from: 10001, to: 20000, rate: 0.2, taxAmount: 2000 },
        { from: 20001, to: 30000, rate: 0.26, taxAmount: 2600 },
        { from: 30001, to: 40000, rate: 0.34, taxAmount: 3400 },
        { from: 40001, to: 60000, rate: 0.39, taxAmount: 7800 },
        { from: 60001, to: 100000, rate: 0.44, taxAmount: 17600 },
      ]);
    });

    it("handles income on the bracket boundaries", () => {
      expect(tax(10000).incomeTax).toBe(900);
      expect(tax(10001).incomeTax).toBe(900.2);
      expect(tax(20000).incomeTax).toBe(2900);
      expect(tax(60000).incomeTax).toBe(16700);
      expect(tax(60000).bracketBreakdown).toHaveLength(5);
      expect(tax(10001).bracketBreakdown).toEqual([
        { from: 0, to: 10000, rate: 0.09, taxAmount: 900 },
        { from: 10001, to: 20000, rate: 0.2, taxAmount: 0.2 },
      ]);
    });
  });

  describe("corporate tax (IKE)", () => {
    it("calculates flat corporate rate", () => {
      const result = calculateGreekTax(
        makeInput({ annualRevenue: 50000, entityType: "ike" }),
      );
      expect(result.incomeTax).toBe(11000); // 50000 * 0.22
      expect(result.dividendTax).toBe(1950); // (50000 - 11000) * 0.05
    });

    it("applies corporate bracket for EPE and AE too", () => {
      for (const entityType of ["epe", "ae"] as const) {
        const result = calculateGreekTax(
          makeInput({ annualRevenue: 100000, entityType }),
        );
        expect(result.incomeTax).toBe(22000);
        expect(result.dividendTax).toBe(3900); // (100000 - 22000) * 0.05
      }
    });

    it("takes the advance at 80% of the tax", () => {
      for (const entityType of ["ike", "epe", "ae"] as const) {
        const normal = calculateGreekTax(
          makeInput({ annualRevenue: 100000, entityType }),
        );
        expect(normal.taxPrepayment).toBe(17600); // 22000 * 0.8
        expect(normal.advanceReduced).toBe(false);
      }
    });

    it("keeps the same company rates in 2027", () => {
      const result = calculateGreekTax(
        makeInput({ annualRevenue: 10000, entityType: "ike", taxYear: 2027 }),
      );
      expect(result.incomeTax).toBe(2200);
      expect(result.taxPrepayment).toBe(1760);
      expect(result.dividendTax).toBe(390); // (10000 - 2200) * 0.05
    });
  });

  describe("partnerships (OE, EE)", () => {
    it("taxes 40000 profit at a flat 22% with an 80% advance", () => {
      for (const entityType of ["oe", "ee"] as const) {
        const result = calculateGreekTax(
          makeInput({ annualRevenue: 40000, entityType }),
        );
        expect(result.incomeTax).toBe(8800);
        expect(result.taxPrepayment).toBe(7040); // 8800 * 0.8
        expect(result.bracketBreakdown).toEqual([
          { from: 0, to: 40000, rate: 0.22, taxAmount: 8800 },
        ]);
      }
    });

    it("gives no dividend tax figure, unlike IKE", () => {
      const oe = calculateGreekTax(
        makeInput({ annualRevenue: 40000, entityType: "oe" }),
      );
      const ike = calculateGreekTax(
        makeInput({ annualRevenue: 40000, entityType: "ike" }),
      );
      expect(oe.dividendTax).toBeNull();
      expect(ike.dividendTax).toBe(1560); // (40000 - 8800) * 0.05
      expect(oe.totalObligations).toBe(
        Math.round((8800 + 7040 + oe.efkaAnnual) * 100) / 100,
      );
    });
  });

  describe("tax prepayment", () => {
    it("uses 55% for normal years", () => {
      const result = calculateGreekTax(
        makeInput({
          annualRevenue: 10000,
        }),
      );
      // incomeTax = 900, prepayment = 900 * 0.55 = 495
      expect(result.taxPrepayment).toBe(495);
    });
  });

  describe("advance minimum", () => {
    it("a freelancer in the start year with 1100 revenue pays no advance", () => {
      const result = calculateGreekTax(
        makeInput({
          annualRevenue: 1100,
          taxYear: 2026,
          businessStartYear: 2026,
        }),
      );
      expect(result.taxPrepayment).toBe(0);
      expect(result.totalObligations).toBeCloseTo(
        result.incomeTax + result.efkaAnnual,
        2,
      );
    });

    it("a freelancer with 1100 revenue and no start year pays the normal advance", () => {
      const result = calculateGreekTax(
        makeInput({ annualRevenue: 1100, taxYear: 2026 }),
      );
      expect(result.taxPrepayment).toBe(54.45);
    });

    it("666.67 revenue in 2027 pays no advance", () => {
      const result = calculateGreekTax(
        makeInput({ annualRevenue: 666.67, taxYear: 2027 }),
      );
      expect(result.taxPrepayment).toBe(0);
    });

    it("666.89 revenue in 2027 keeps the advance of 30.01", () => {
      const result = calculateGreekTax(
        makeInput({ annualRevenue: 666.89, taxYear: 2027 }),
      );
      expect(result.incomeTax).toBe(60.02);
      expect(result.taxPrepayment).toBe(30.01);
    });

    it("700 revenue in 2027 pays the normal advance", () => {
      const result = calculateGreekTax(
        makeInput({ annualRevenue: 700, taxYear: 2027 }),
      );
      expect(result.taxPrepayment).toBe(31.5);
    });

    it("ike with 100 revenue pays 17.6", () => {
      const result = calculateGreekTax(
        makeInput({ annualRevenue: 100, entityType: "ike", taxYear: 2026 }),
      );
      expect(result.taxPrepayment).toBe(17.6);
    });
  });

  describe("tax year", () => {
    const base = { annualRevenue: 18000 };

    it("advance is 55% in 2026", () => {
      // 10000 x 9% + 8000 x 20% = 2500; 2500 x 0.55 = 1375
      const r = calculateGreekTax(makeInput({ ...base, taxYear: 2026 }));
      expect(r.incomeTax).toBe(2500);
      expect(r.taxPrepayment).toBe(1375);
    });

    it("advance is 50% in 2027", () => {
      // 2500 x 0.50 = 1250
      const r = calculateGreekTax(makeInput({ ...base, taxYear: 2027 }));
      expect(r.taxPrepayment).toBe(1250);
    });

    it("defaults to 2026", () => {
      // 2500 x 0.55 = 1375
      expect(calculateGreekTax(makeInput(base)).taxPrepayment).toBe(1375);
    });

    it("2025 scale gives 13,900 on 50,000", () => {
      // 900 + 2200 + 2800 + 3600 + 4400 = 13900. The 2026 scale gives 12800.
      const r2025 = calculateGreekTax(makeInput({ taxYear: 2025 }));
      expect(r2025.incomeTax).toBe(13900);
      expect(calculateGreekTax(makeInput({ taxYear: 2026 })).incomeTax).toBe(
        12800,
      );
    });

    it("2025 has no youth discount", () => {
      // 900 + 2200 + 2800 = 5900, whatever the birth date
      // Fixed clock: in 2026 the same person (24) would pay 2,600.
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
      try {
        const input = { annualRevenue: 30000, taxYear: 2025 };
        const young = calculateGreekTax(
          makeInput({ ...input, birthDate: "2002-06-15" }),
        );
        expect(young.incomeTax).toBe(5900);
        expect(young.incomeTax).toBe(
          calculateGreekTax(makeInput(input)).incomeTax,
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      ["2026-06-01", "2002-06-15", 2600],
      ["2027-03-01", "2002-06-15", 2600],
      ["2026-06-01", "1996-06-15", 4400],
      ["2027-03-01", "1996-06-15", 4400],
    ])(
      "tax year 2026 on %s, born %s: age is counted at 31 Dec 2026",
      (today, birthDate, expected) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(`${today}T12:00:00Z`));
        try {
          const r = calculateGreekTax(
            makeInput({ annualRevenue: 30000, taxYear: 2026, birthDate }),
          );
          expect(r.incomeTax).toBe(expected);
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it("a year before 2025 is a typed tax_table_missing result", () => {
      expect(calculate(makeInput({ taxYear: 2024 }))).toEqual({
        error: "tax_table_missing",
        table: "gr.income_tax",
        year: 2024,
      });
    });
  });

  describe("EFKA categories", () => {
    it("is the circular total plus the 10 EUR levy, per class", () => {
      const circular = [250.77, 300.93, 360.63, 433.47, 519.45, 675.87];
      expect(GREEK_EFKA_UNEMPLOYMENT_LEVY_MONTHLY).toBe(10);
      GREEK_EFKA_2026.selfEmployed.categories.forEach((c, i) => {
        expect(c.monthly).toBe(
          Math.round(
            (circular[i] + GREEK_EFKA_UNEMPLOYMENT_LEVY_MONTHLY) * 100,
          ) / 100,
        );
      });
      // Class 3: 370.63 x 12 = 4,447.56.
      const r = calculateGreekTax(makeInput({ efkaCategory: 3 }));
      expect(r.efkaAnnual).toBe(4447.56);
    });

    it("calculates annual for all 6 categories", () => {
      const categories = GREEK_EFKA_2026.selfEmployed.categories;
      for (let i = 0; i < categories.length; i++) {
        const result = calculateGreekTax(makeInput({ efkaCategory: i + 1 }));
        const expected = Math.round(categories[i].monthly * 12 * 100) / 100;
        expect(result.efkaAnnual).toBe(expected);
      }
    });

    it("2025 annual EFKA is the circular 2/2025 total plus the levy, times 12, per class", () => {
      const monthly = [254.65, 303.59, 361.84, 432.9, 516.78, 669.39];
      const annual = [3055.8, 3643.08, 4342.08, 5194.8, 6201.36, 8032.68];
      const categories = taxTableFor(socialSecurityTable, 2025).values
        .selfEmployed.categories;
      for (let i = 1; i <= 6; i++) {
        expect(categories[i - 1].monthly).toBe(monthly[i - 1]);
        const r = calculateGreekTax(
          makeInput({ efkaCategory: i, taxYear: 2025 }),
        );
        expect(r.efkaAnnual).toBe(annual[i - 1]);
      }
    });

    it("2025 employed cap is 7572.62, 2026 stays 7761.14", () => {
      expect(
        taxTableFor(socialSecurityTable, 2025).values.employed.monthlyCap,
      ).toBe(7572.62);
      expect(
        taxTableFor(socialSecurityTable, 2026).values.employed.monthlyCap,
      ).toBe(7761.14);
    });
  });

  describe("effective rate", () => {
    it("computes total obligations and effective rate", () => {
      const result = calculateGreekTax(makeInput({ annualRevenue: 50000 }));
      const efkaAnnual =
        Math.round(
          GREEK_EFKA_2026.selfEmployed.categories[0].monthly * 12 * 100,
        ) / 100;
      const expected = result.incomeTax + result.taxPrepayment + efkaAnnual;
      expect(result.totalObligations).toBeCloseTo(expected, 2);
      expect(result.effectiveRate).toBeCloseTo((expected / 50000) * 100, 2);
    });
  });
});

describe("new business advance", () => {
  const advance = (overrides: Partial<TaxProjectionInput>) => {
    const r = calculateGreekTax(makeInput(overrides));
    return [r.taxPrepayment, r.advanceReduced];
  };

  // Income tax 22000, full advance 22000 * 0.8 = 17600, halved 8800.
  it.each(["ike", "epe", "ae"] as const)(
    "%s: half the advance in years 1 to 3, full in year 4",
    (entityType) => {
      const base = {
        annualRevenue: 100000,
        entityType,
        businessStartYear: 2025,
      };
      expect(advance({ ...base, taxYear: 2025 })).toEqual([8800, true]);
      expect(advance({ ...base, taxYear: 2026 })).toEqual([8800, true]);
      expect(advance({ ...base, taxYear: 2027 })).toEqual([8800, true]);
      expect(advance({ ...base, taxYear: 2028 })).toEqual([17600, false]);
    },
  );

  // Income tax 40000 * 0.22 = 8800, full advance 7040, halved 3520.
  it.each(["oe", "ee"] as const)(
    "%s: half the advance in years 1 to 3, full in year 4",
    (entityType) => {
      const base = {
        annualRevenue: 40000,
        entityType,
        businessStartYear: 2025,
      };
      expect(advance({ ...base, taxYear: 2025 })).toEqual([3520, true]);
      expect(advance({ ...base, taxYear: 2026 })).toEqual([3520, true]);
      expect(advance({ ...base, taxYear: 2027 })).toEqual([3520, true]);
      expect(advance({ ...base, taxYear: 2028 })).toEqual([7040, false]);
    },
  );

  it("gives no reduction to a company or partnership from a conversion or merger", () => {
    const base = {
      businessStartYear: 2026,
      formedByConversionOrMerger: true,
      taxYear: 2026,
    };
    expect(
      advance({ ...base, entityType: "ike", annualRevenue: 100000 }),
    ).toEqual([17600, false]); // 22000 * 0.8
    expect(
      advance({ ...base, entityType: "oe", annualRevenue: 40000 }),
    ).toEqual([7040, false]); // 8800 * 0.8
  });

  // Income tax 10000 * 0.09 + 8000 * 0.20 = 2500; advance 2026: 2500 * 0.55 = 1375,
  // 2027: 2500 * 0.50 = 1250; halved 687.5 and 625.
  it("freelancer: half the advance in the start year only", () => {
    const base = { annualRevenue: 18000, entityType: "freelancer" as const };
    expect(
      advance({ ...base, taxYear: 2026, businessStartYear: 2026 }),
    ).toEqual([687.5, true]);
    expect(
      advance({ ...base, taxYear: 2027, businessStartYear: 2026 }),
    ).toEqual([1250, false]);
    expect(
      advance({ ...base, taxYear: 2027, businessStartYear: 2027 }),
    ).toEqual([625, true]);
  });

  it("ignores the conversion switch for a freelancer", () => {
    expect(
      advance({
        annualRevenue: 18000,
        taxYear: 2026,
        businessStartYear: 2026,
        formedByConversionOrMerger: true,
      }),
    ).toEqual([687.5, true]);
  });

  it("gives no reduction for a tax year before the start year", () => {
    expect(
      advance({
        annualRevenue: 18000,
        taxYear: 2026,
        businessStartYear: 2027,
      }),
    ).toEqual([1375, false]);
    expect(
      advance({
        annualRevenue: 100000,
        entityType: "ike",
        taxYear: 2026,
        businessStartYear: 2027,
      }),
    ).toEqual([17600, false]);
  });

  it("gives no reduction when the start year is unknown", () => {
    expect(advance({ annualRevenue: 18000, taxYear: 2026 })).toEqual([
      1375,
      false,
    ]);
    expect(
      advance({ annualRevenue: 100000, entityType: "ike", taxYear: 2026 }),
    ).toEqual([17600, false]);
  });
});

describe("new business advance: worked cases", () => {
  const advance = (overrides: Partial<TaxProjectionInput>) => {
    const r = calculateGreekTax(makeInput(overrides));
    return [r.taxPrepayment, r.advanceReduced];
  };

  // IKE, profit 33,333.33: tax 33,333.33 x 22% = 7,333.33. Full advance
  // 7,333.33 x 80% = 5,866.66, half of the rate 7,333.33 x 40% = 2,933.33.
  it("IKE: start year 2026 is year 1, 2024 year 3, 2023 year 4", () => {
    const base = {
      annualRevenue: 33333.33,
      entityType: "ike" as const,
      taxYear: 2026,
    };
    expect(advance({ ...base, businessStartYear: 2026 })).toEqual([
      2933.33,
      true,
    ]);
    expect(advance({ ...base, businessStartYear: 2024 })).toEqual([
      2933.33,
      true,
    ]);
    expect(advance({ ...base, businessStartYear: 2023 })).toEqual([
      5866.66,
      false,
    ]);
  });

  // Freelancer, profit 23,456.78 in 2026: 900 + 2,000 + 3,456.78 x 26% = 3,798.76.
  // Full advance 3,798.76 x 55% = 2,089.32, halved 3,798.76 x 27.5% = 1,044.66.
  it("freelancer: halved in year 1, full in year 2 of 2026", () => {
    const base = {
      annualRevenue: 23456.78,
      entityType: "freelancer" as const,
      taxYear: 2026,
    };
    expect(advance({ ...base, businessStartYear: 2026 })).toEqual([
      1044.66,
      true,
    ]);
    expect(advance({ ...base, businessStartYear: 2025 })).toEqual([
      2089.32,
      false,
    ]);
  });

  // Declared the start in December 2025, first business income in 2026: the
  // user enters 2026. Tax 2,500, advance 2,500 x 55% x 1/2 = 687.50 in 2026,
  // the full 1,375 in 2027 at 50%: 1,250.
  it("freelancer: the year of the first income counts, not the year of the declaration", () => {
    const base = { annualRevenue: 18000, entityType: "freelancer" as const };
    expect(
      advance({ ...base, taxYear: 2026, businessStartYear: 2026 }),
    ).toEqual([687.5, true]);
    expect(
      advance({ ...base, taxYear: 2026, businessStartYear: 2025 }),
    ).toEqual([1375, false]);
    expect(
      advance({ ...base, taxYear: 2027, businessStartYear: 2026 }),
    ).toEqual([1250, false]);
  });

  // OE from a conversion: tax 33,333.33 x 22% = 7,333.33, advance x 80% = 5,866.66.
  it("OE from a conversion or merger pays the full advance in its start year", () => {
    expect(
      advance({
        annualRevenue: 33333.33,
        entityType: "oe",
        taxYear: 2026,
        businessStartYear: 2026,
        formedByConversionOrMerger: true,
      }),
    ).toEqual([5866.66, false]);
  });
});

describe("getDefaultProjectionInput", () => {
  it("extrapolates annual revenue from YTD", () => {
    const projected = getDefaultProjectionInput(25000, 6);
    expect(projected).toBe(50000);
  });

  it("handles zero months elapsed", () => {
    const projected = getDefaultProjectionInput(0, 0);
    expect(projected).toBe(0);
  });
});
