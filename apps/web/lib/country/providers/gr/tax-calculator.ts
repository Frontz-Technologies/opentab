import {
  GREEK_INCOME_TAX_BRACKETS_BY_YEAR,
  GREEK_CORPORATE_TAX,
  GREEK_EFKA_2026,
  greekAdvanceRate,
  type IncomeTaxBand,
} from "@/lib/country/providers/gr";
import type {
  TaxProjectionInput,
  TaxProjectionResult,
  BracketBreakdown,
} from "@/lib/reports/tax/types";

function getAge(birthDate: string, atDate: Date): number {
  const birth = new Date(birthDate);
  let age = atDate.getFullYear() - birth.getFullYear();
  const monthDiff = atDate.getMonth() - birth.getMonth();
  if (
    monthDiff < 0 ||
    (monthDiff === 0 && atDate.getDate() < birth.getDate())
  ) {
    age--;
  }
  return age;
}

const RULES_YEAR = 2026;
const FIRST_SUPPORTED_YEAR = 2025;
// The 2025 scale has no youth bands.
const YOUTH_BANDS_FROM_YEAR = 2026;

/** Bands of the latest table year at or before `taxYear`. */
export function pickBrackets(
  table: Record<number, IncomeTaxBand[]>,
  taxYear: number,
): IncomeTaxBand[] {
  const keys = Object.keys(table).map(Number);
  const best = keys.filter((k) => k <= taxYear).sort((a, b) => b - a)[0];
  if (best === undefined) {
    throw new Error(`No Greek tax rules for tax year ${taxYear}`);
  }
  return table[best];
}

function getBracketRate(bracket: IncomeTaxBand, age: number | null): number {
  if (age === null) return bracket.rate;
  // Under 25: first two brackets (0-10000 and 10001-20000) at 0%
  if (age < 25) return bracket.max <= 20000 ? 0 : bracket.rate;
  // 26 to 30: second bracket at 9% instead of 20%.
  // Age 25: art. 15 par. 1 case e (L. 5246/2025) says "up to 25" for 0%, but
  // age counting is unconfirmed; no discount only overstates tax.
  if (age >= 26 && age <= 30 && bracket.min === 10001) return 0.09;
  return bracket.rate;
}

function sumBracketTax(
  taxableIncome: number,
  age: number | null,
  brackets: IncomeTaxBand[],
): { incomeTax: number; bracketBreakdown: BracketBreakdown[] } {
  let incomeTax = 0;
  let taxed = 0;
  const bracketBreakdown: BracketBreakdown[] = [];
  for (const bracket of brackets) {
    if (taxed >= taxableIncome) break;
    const bracketCeiling =
      bracket.max === Infinity ? taxableIncome : bracket.max;
    const taxable = Math.min(taxableIncome, bracketCeiling) - taxed;
    if (taxable <= 0) continue;

    const effectiveRate = getBracketRate(bracket, age);
    const taxAmount = Math.round(taxable * effectiveRate * 100) / 100;
    incomeTax += taxAmount;
    bracketBreakdown.push({
      from: bracket.min,
      to: bracketCeiling,
      rate: effectiveRate,
      taxAmount,
    });
    taxed += taxable;
  }
  return { incomeTax, bracketBreakdown };
}

export function calculateGreekTax(
  input: TaxProjectionInput,
): TaxProjectionResult {
  const taxableIncome = Math.max(
    0,
    input.annualRevenue - input.deductibleExpenses,
  );

  const taxYear = input.taxYear ?? RULES_YEAR;
  if (taxYear < FIRST_SUPPORTED_YEAR) {
    throw new Error(`No Greek tax rules for tax year ${taxYear}`);
  }

  let incomeTax: number;
  let dividendTax: number | null = null;
  let bracketBreakdown: BracketBreakdown[];

  if (input.entityType === "freelancer") {
    // Youth bands use the age on 31 December of the tax year.
    const age =
      input.birthDate && taxYear >= YOUTH_BANDS_FROM_YEAR
        ? getAge(input.birthDate, new Date(taxYear, 11, 31))
        : null;
    const brackets = pickBrackets(GREEK_INCOME_TAX_BRACKETS_BY_YEAR, taxYear);

    ({ incomeTax, bracketBreakdown } = sumBracketTax(
      taxableIncome,
      age,
      brackets,
    ));
  } else {
    // Legal entities (IKE, EPE, AE and partnerships OE, EE): flat 22% under
    // art. 58 par. 1(a) ν. 4172/2013, simple or double-entry books alike
    // (ν. 4646/2019 art. 22, ν. 4799/2021 art. 120). Advance (art. 71 par. 1,
    // 3): 80% of the tax, halved for a new entity's first 3 years unless it
    // came from a conversion or merger. The 5% distribution tax depends on
    // books and payout for OE and EE, so their dividendTax is null.
    incomeTax =
      Math.round(taxableIncome * GREEK_CORPORATE_TAX.corporateRate * 100) / 100;
    if (input.entityType !== "oe" && input.entityType !== "ee") {
      dividendTax =
        Math.round(
          (taxableIncome - incomeTax) * GREEK_CORPORATE_TAX.dividendRate * 100,
        ) / 100;
    }
    bracketBreakdown = [
      {
        from: 0,
        to: taxableIncome,
        rate: GREEK_CORPORATE_TAX.corporateRate,
        taxAmount: incomeTax,
      },
    ];
  }

  // A freelancer's first year pays half the advance rate of that year.
  const prepaymentRate =
    input.entityType === "freelancer"
      ? greekAdvanceRate(taxYear) * (input.isFirstYear ? 0.5 : 1)
      : input.isFirstYear
        ? GREEK_CORPORATE_TAX.prepaymentFirstYear
        : GREEK_CORPORATE_TAX.prepaymentRate;
  const taxPrepayment = Math.round(incomeTax * prepaymentRate * 100) / 100;

  const efkaCategories = GREEK_EFKA_2026.selfEmployed.categories;
  const categoryIndex = Math.max(
    0,
    Math.min(input.efkaCategory - 1, efkaCategories.length - 1),
  );
  const efkaAnnual =
    Math.round(efkaCategories[categoryIndex].monthly * 12 * 100) / 100;

  const totalObligations =
    Math.round(
      (incomeTax + taxPrepayment + efkaAnnual + (dividendTax ?? 0)) * 100,
    ) / 100;

  const effectiveRate =
    input.annualRevenue > 0
      ? Math.round((totalObligations / input.annualRevenue) * 10000) / 100
      : 0;

  return {
    taxableIncome,
    incomeTax,
    taxPrepayment,
    efkaAnnual,
    dividendTax,
    totalObligations,
    effectiveRate,
    bracketBreakdown,
  };
}

export function getDefaultProjectionInput(
  ytdRevenue: number,
  monthsElapsed: number,
  _efkaCategory: number,
): number {
  if (monthsElapsed <= 0) return ytdRevenue;
  return Math.round((ytdRevenue / monthsElapsed) * 12 * 100) / 100;
}
