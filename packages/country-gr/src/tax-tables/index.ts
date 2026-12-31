import {
  taxTableFor,
  validateTaxTable,
  type TaxTable,
  type VatRate,
} from "@opentab/country-kit";
import vat from "./vat.json";
import vatExemptions from "./vat-exemptions.json";
import incomeTax from "./income-tax.json";
import socialSecurity from "./social-security.json";
import corporate from "./corporate.json";
import advance from "./advance.json";
import advanceMinimum from "./advance-minimum.json";
import newBusinessAdvance from "./new-business-advance.json";

/**
 * Hosts a source link may use (with or without "www."): official government pages only.
 * `ec.europa.eu` is here for the European Commission's published EU code lists (VATEX).
 */
export const SOURCE_HOSTS = [
  "aade.gr",
  "efka.gov.gr",
  "minfin.gov.gr",
  "minfin.gr",
  "api.et.gr",
  "et.gr",
  "ec.europa.eu",
];

/** `max: null` is the open top band. */
export interface IncomeTaxBandData {
  min: number;
  max: number | null;
  rate: number;
}

export interface SocialSecurityValues {
  /** Monthly levy already included in each category's `monthly`. */
  unemploymentLevyMonthly: number;
  selfEmployed: {
    categories: Array<{ level: number; monthly: number; label: string }>;
    defaultCategory: number;
  };
  /** Rates are left out for a year until a primary source confirms them. */
  employed: {
    employerRate?: number;
    employeeRate?: number;
    monthlyCap: number;
  };
}

export interface CorporateValues {
  corporateRate: number;
  dividendRate: number;
  prepaymentRate: number;
}

/** UNCL 5305 VAT category codes a 0% line can carry (EN 16931). */
export const VAT_EXEMPTION_CATEGORIES = [
  "E",
  "Z",
  "G",
  "K",
  "O",
  "AE",
] as const;
export type VatExemptionCategory = (typeof VAT_EXEMPTION_CATEGORIES)[number];

/** A reason for VAT at 0%, as sourced; the category tells exempt from zero-rated, export, intra-EU supply or outside scope. */
export interface VatExemption {
  id: string;
  label: string;
  categoryCode: VatExemptionCategory;
  /** EN 16931 VATEX code; null where the list has none. */
  vatexCode: string | null;
  /** VAT Code article, as myDATA names it (Law 2859/2000; Law 5144/2024 renumbered it). */
  provision: string;
  /** Whether input VAT on the related costs is deductible. */
  deductible: boolean;
  /** myDATA exemption category (API documentation v1.0.9, section 8.3). */
  myDataCode: number;
}

/**
 * One code of the official myDATA exemption list. `listed`: carried by an
 * `exemptions` entry. `oss`: a One-Stop-Shop scheme, outside the Greek VAT.
 * `unconfirmed`: the meaning of its article is not sourced here, so a received
 * document keeps it as exempt (E) with the raw number.
 */
export interface MyDataExemptionCode {
  code: number;
  description: string;
  group: "listed" | "oss" | "unconfirmed";
}

export interface VatExemptionValues {
  exemptions: VatExemption[];
  myDataCodes: MyDataExemptionCode[];
}

export const vatTable = vat as TaxTable<{ rates: VatRate[] }>;
export const vatExemptionsTable = vatExemptions as TaxTable<VatExemptionValues>;
export const incomeTaxTable = incomeTax as TaxTable<{
  bands: IncomeTaxBandData[];
}>;
export const socialSecurityTable =
  socialSecurity as TaxTable<SocialSecurityValues>;
export const corporateTable = corporate as TaxTable<CorporateValues>;
export const advanceTable = advance as TaxTable<{ freelancerRate: number }>;
export const advanceMinimumTable = advanceMinimum as TaxTable<{
  freelancerMinimum: number;
}>;
export const newBusinessAdvanceTable = newBusinessAdvance as TaxTable<{
  /** Share of the advance that stays due in the reduced period. */
  share: number;
  /** Years from the start year, companies and partnerships. */
  companyYears: number;
  /** Years from the start year, freelancers. */
  freelancerYears: number;
}>;

export const TAX_TABLES: TaxTable<unknown>[] = [
  vatTable,
  vatExemptionsTable,
  incomeTaxTable,
  socialSecurityTable,
  corporateTable,
  advanceTable,
  advanceMinimumTable,
  newBusinessAdvanceTable,
];

// Checked when the package loads, so a bad edit fails loudly, not in a report.
// The future-review-date rule needs a clock and is checked in the tests.
for (const table of TAX_TABLES) validateTaxTable(table);

export interface EmployedRates {
  employerRate: number;
  employeeRate: number;
  monthlyCap: number;
}

/** Employer and employee rates for a year, or a typed result when none is stored. */
export function employedRatesFor(
  year: number,
): EmployedRates | { error: "employed_rates_missing"; year: number } {
  const { employerRate, employeeRate, monthlyCap } = taxTableFor(
    socialSecurityTable,
    year,
  ).values.employed;
  if (employerRate === undefined || employeeRate === undefined) {
    return { error: "employed_rates_missing", year };
  }
  return { employerRate, employeeRate, monthlyCap };
}
