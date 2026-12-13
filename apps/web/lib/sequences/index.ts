/**
 * Sequences module: how documents get their numbers. Depends only on
 * `@opentab/db`, so any module may import it without creating a cycle.
 * The formatters are pure and safe in client components.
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
