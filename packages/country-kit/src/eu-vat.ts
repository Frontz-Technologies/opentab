import {
  taxTableFor,
  validateTaxTable,
  TaxTableMissingError,
  type TaxTable,
} from "./tax-table";
import euVatData from "./tax-tables/eu-vat.json";

export const euVatTable: TaxTable<{ rates: Record<string, number> }> =
  euVatData as TaxTable<{ rates: Record<string, number> }>;

validateTaxTable(euVatTable);

/** Standard VAT rate of an EU Member State for a year, or null when not covered. */
export function euStandardVatRate(code: string, year: number): number | null {
  let rates: Record<string, number>;
  try {
    rates = taxTableFor(euVatTable, year).values.rates;
  } catch (error) {
    if (error instanceof TaxTableMissingError) return null;
    throw error;
  }
  return Object.hasOwn(rates, code) ? rates[code] : null;
}
