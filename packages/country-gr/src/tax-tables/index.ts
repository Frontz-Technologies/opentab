import {
  validateTaxTable,
  type TaxTable,
  type VatRate,
} from "@opentab/country-kit";
import vat from "./vat.json";
import incomeTax from "./income-tax.json";
import socialSecurity from "./social-security.json";
import corporate from "./corporate.json";
import advance from "./advance.json";

/** Hosts a source link may use: official government pages only. */
export const SOURCE_HOSTS = [
  "aade.gr",
  "www.aade.gr",
  "efka.gov.gr",
  "www.efka.gov.gr",
  "minfin.gr",
  "www.minfin.gr",
  "minfin.gov.gr",
  "api.et.gr",
  "et.gr",
  "www.et.gr",
];

/** `max: null` is the open top band. */
export interface IncomeTaxBandData {
  min: number;
  max: number | null;
  rate: number;
}

export interface EfkaCategory {
  level: number;
  monthly: number;
  label: string;
}

export interface SocialSecurityValues {
  /** Monthly levy already included in each category's `monthly`. */
  unemploymentLevyMonthly: number;
  selfEmployed: { categories: EfkaCategory[]; defaultCategory: number };
  employed: { employerRate: number; employeeRate: number; monthlyCap: number };
}

export interface CorporateValues {
  corporateRate: number;
  dividendRate: number;
  prepaymentRate: number;
  prepaymentFirstYear: number;
}

export const vatTable = vat as TaxTable<{ rates: VatRate[] }>;
export const incomeTaxTable = incomeTax as TaxTable<{
  bands: IncomeTaxBandData[];
}>;
export const socialSecurityTable =
  socialSecurity as TaxTable<SocialSecurityValues>;
export const corporateTable = corporate as TaxTable<CorporateValues>;
export const advanceTable = advance as TaxTable<{ freelancerRate: number }>;

export const TAX_TABLES: TaxTable<unknown>[] = [
  vatTable,
  incomeTaxTable,
  socialSecurityTable,
  corporateTable,
  advanceTable,
];

// Checked when the package loads, so a bad edit fails loudly, not in a report.
// The future-review-date rule needs a clock and is checked in the tests.
for (const table of TAX_TABLES) validateTaxTable(table, "9999-12-31");
