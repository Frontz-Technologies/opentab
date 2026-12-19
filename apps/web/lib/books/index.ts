/**
 * Booked-record rules: money, totals and rounding.
 *
 * @example
 *   import { computeDocument } from "@/lib/books";
 *
 *   const { lines, totals } = computeDocument({
 *     currency: "EUR",
 *     pricesIncludeTax: false,
 *     lines: [{ position: 1, quantity: "1", unitPrice: "100.00", taxes: [] }],
 *   });
 */

// money and totals (A2a)
export { Money, minorUnits, roundAmount, sumAmounts } from "./money";
export { allocateLargestRemainder } from "./allocate";
export {
  computeDocument,
  InvalidTotalsInputError,
  totalsFromRows,
} from "./totals";
export type {
  ComputedLine,
  ComputedTax,
  DocumentTaxInput,
  LineInput,
  TaxInput,
  TaxType,
  Totals,
} from "./totals";
