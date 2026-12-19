/**
 * Document numbering. Depends only on @opentab/db, so imports never cycle.
 * Formatters are pure and safe in client components.
 */
export {
  formatInvoiceNumber,
  renderInvoiceNumberPattern,
} from "./number-format";
export type {
  NumberFormatOptions,
  RenderPatternOptions,
} from "./number-format";
export { nextSequenceNumbers } from "./sequence-numbers";
export type { SequenceType } from "./sequence-numbers";
export { numberLandedRows, pendingNumber } from "./landed-rows";
