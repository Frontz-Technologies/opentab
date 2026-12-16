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
  // Age 25: art. 15 par. 1 case e (L. 5246/2025) says "up to 25" for 0%, but how age
  // is counted is unconfirmed (#352). Safe default: no discount, it can only overstate tax.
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
    // Legal entities: IKE, EPE, AE and the partnerships OE, EE.
    //
    // Rate, art. 58 par. 1(a) ν. 4172/2013 (ΚΦΕ), current text: "Τα κέρδη από
    // επιχειρηματική δραστηριότητα που αποκτούν τα νομικά πρόσωπα και οι
    // νομικές οντότητες που τηρούν διπλογραφικά βιβλία [...], καθώς και οι
    // υπόχρεοι των περ. β’, γ’, δ’, ε’, στ’ και ζ’ του άρθρου 45 που τηρούν
    // απλογραφικά βιβλία, φορολογούνται με συντελεστή είκοσι τέσσερα τοις
    // εκατό (24%) για τα εισοδήματα των φορολογικών ετών 2019 και 2020. Για
    // τα εισοδήματα του φορολογικού έτους 2021 και εφεξής ο συντελεστής [...]
    // μειώνεται σε είκοσι δύο τοις εκατό (22%)."
    // So OE and EE (art. 45) pay the same flat 22% on simple or double-entry
    // books: ν. 4646/2019 art. 22 put simple-books entities on the flat rate,
    // ν. 4799/2021 art. 120 cut it to 22%.
    //
    // Advance, art. 71 ΚΦΕ: par. 1, as replaced by ν. 4799/2021 art. 119 (tax
    // years 2021 on): "Με βάση τη δήλωση που υποβάλλει το νομικό πρόσωπο ή η
    // νομική οντότητα [...] βεβαιώνεται ποσό ίσο με ογδόντα τοις εκατό (80%)
    // του φόρου που προκύπτει για τον φόρο που αναλογεί στο εισόδημα του
    // διανυόμενου φορολογικού έτους." Par. 3: "Τα ποσοστά των προηγούμενων
    // παραγράφων μειώνονται κατά πενήντα τοις εκατό (50%) για τα νέα νομικά
    // πρόσωπα κατά τα τρία (3) πρώτα οικονομικά έτη από τη δήλωση έναρξης
    // εργασιών τους. Η μείωση αυτή δεν εφαρμόζεται για τα νομικά πρόσωπα που
    // προέρχονται από μετατροπή ή συγχώνευση άλλων επιχειρήσεων [...]."
    //
    // The 5% distribution tax is not modelled for OE and EE: it depends on
    // the type of books and on what is distributed, so their dividendTax is null.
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
