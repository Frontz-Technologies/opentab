/**
 * The pure part of the books: money and totals, safe in a client component.
 * The index reaches the database, so a browser bundle imports this instead.
 *
 * @example
 *   import { computeDocument, Money } from "@/lib/books/client";
 */
export { Money, ROUNDING_TOLERANCE } from "./money";
export { computeDocument, totalsFromRows } from "./totals";
export { contentOf } from "./echo";
export { UNIT_CODES } from "./units";
export type { UnitCode } from "./units";
export { canBePaidOn } from "./paid-date";
export { MOST_AMOUNT } from "./limits";
export * from "./vat-exemption";
export { quoteFigures, withFigures } from "./quote-figures";
