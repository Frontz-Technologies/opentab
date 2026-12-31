import {
  taxTableFor,
  TaxTableMissingError,
  type TaxProjectionInput,
  type TaxProjectionResult,
  type TaxTableMissing,
  type BracketBreakdown,
} from "@opentab/country-kit";
import {
  advanceMinimumTable,
  advanceTable,
  corporateTable,
  TAX_TABLES,
  incomeTaxTable,
  newBusinessAdvanceTable,
  socialSecurityTable,
  type IncomeTaxBandData,
} from "./tax-tables";

export type IncomeTaxBand = { min: number; max: number; rate: number };

/** The bands of one table year, with the open top band as Infinity. */
export function incomeTaxBands(taxYear: number): IncomeTaxBand[] {
  return taxTableFor(incomeTaxTable, taxYear).values.bands.map(
    (b: IncomeTaxBandData) => ({ ...b, max: b.max ?? Infinity }),
  );
}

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

/** The year the provider's displayed rules describe. */
export const RULES_YEAR = 2026;
// The 2025 scale has no youth bands.
const YOUTH_BANDS_FROM_YEAR = 2026;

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

/** The first Greek tax table with no entry for `year`, or null. */
export function missingGreekTaxTable(
  year: number,
): Omit<TaxTableMissing, "error"> | null {
  for (const table of TAX_TABLES) {
    try {
      taxTableFor(table, year);
    } catch (e) {
      if (e instanceof TaxTableMissingError) {
        return { table: e.table, year: e.year };
      }
      throw e;
    }
  }
  return null;
}

/** A year with no table gives the typed `tax_table_missing` result. */
export function calculateGreekTax(
  input: TaxProjectionInput,
): TaxProjectionResult | TaxTableMissing {
  try {
    return computeGreekTax(input);
  } catch (e) {
    if (e instanceof TaxTableMissingError) {
      return { error: "tax_table_missing", table: e.table, year: e.year };
    }
    throw e;
  }
}

function computeGreekTax(input: TaxProjectionInput): TaxProjectionResult {
  const taxableIncome = Math.max(
    0,
    input.annualRevenue - input.deductibleExpenses,
  );

  const taxYear = input.taxYear ?? RULES_YEAR;
  // The scale decides first, so a year before the tables names this table.
  const bands = incomeTaxBands(taxYear);
  const corporate = taxTableFor(corporateTable, taxYear).values;

  let incomeTax: number;
  let dividendTax: number | null = null;
  let bracketBreakdown: BracketBreakdown[];

  if (input.entityType === "freelancer") {
    // Youth bands use the age on 31 December of the tax year.
    const age =
      input.birthDate && taxYear >= YOUTH_BANDS_FROM_YEAR
        ? getAge(input.birthDate, new Date(taxYear, 11, 31))
        : null;

    ({ incomeTax, bracketBreakdown } = sumBracketTax(
      taxableIncome,
      age,
      bands,
    ));
  } else {
    // Legal entities (IKE, EPE, AE and partnerships OE, EE): flat 22% under
    // art. 58 par. 1(a) ν. 4172/2013, simple or double-entry books alike
    // (ν. 4646/2019 art. 22, ν. 4799/2021 art. 120). Advance (art. 71 par. 1,
    // 3): 80% of the tax, halved for a new entity's first 3 years unless it
    // came from a conversion or merger. The 5% distribution tax depends on
    // books and payout for OE and EE, so their dividendTax is null.
    incomeTax = Math.round(taxableIncome * corporate.corporateRate * 100) / 100;
    if (input.entityType !== "oe" && input.entityType !== "ee") {
      dividendTax =
        Math.round((taxableIncome - incomeTax) * corporate.dividendRate * 100) /
        100;
    }
    bracketBreakdown = [
      {
        from: 0,
        to: taxableIncome,
        rate: corporate.corporateRate,
        taxAmount: incomeTax,
      },
    ];
  }

  // A new business pays a share of the advance (AADE handbook May 2026, p. 47: half of
  // the applicable advance, not a separate rate) from its start year on, for
  // the table's number of years; a company from a conversion or merger never.
  const baseRate =
    input.entityType === "freelancer"
      ? taxTableFor(advanceTable, taxYear).values.freelancerRate
      : corporate.prepaymentRate;
  const newBusiness = taxTableFor(newBusinessAdvanceTable, taxYear).values;
  const isFreelancer = input.entityType === "freelancer";
  const reducedYears = isFreelancer
    ? newBusiness.freelancerYears
    : newBusiness.companyYears;
  const advanceReduced =
    input.businessStartYear !== undefined &&
    taxYear >= input.businessStartYear &&
    taxYear < input.businessStartYear + reducedYears &&
    (isFreelancer || !input.formedByConversionOrMerger);
  const prepaymentRate = baseRate * (advanceReduced ? newBusiness.share : 1);
  const advance = Math.round(incomeTax * prepaymentRate * 100) / 100;
  // AADE: an individual's advance up to this amount is not charged.
  const notCharged =
    isFreelancer &&
    advance <=
      taxTableFor(advanceMinimumTable, taxYear).values.freelancerMinimum;
  const taxPrepayment = notCharged ? 0 : advance;

  const efkaCategories = taxTableFor(socialSecurityTable, taxYear).values
    .selfEmployed.categories;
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
    advanceReduced,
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
): number {
  if (monthsElapsed <= 0) return ytdRevenue;
  return Math.round((ytdRevenue / monthsElapsed) * 12 * 100) / 100;
}
