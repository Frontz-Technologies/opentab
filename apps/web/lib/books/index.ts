/**
 * Booked-record rules: money, totals and rounding, document kinds, the
 * action map and unit codes.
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

// kinds, action map and unit codes (A2b)
export {
  CREDIT_KINDS,
  DIRECTION,
  KINDS,
  LINK_PAIRS,
  SIGN,
  TYPE_CODE,
  canLink,
} from "./kinds";
export type { Kind, LinkType } from "./kinds";
export {
  ACTIONS,
  KIND_STATUSES,
  allowedActions,
  resolveAction,
} from "./transitions";
export type { ActionEntry, DocState } from "./transitions";
export { UNIT_CODES, isServiceUnit, unitCodeFor } from "./units";
export type { UnitCode } from "./units";

// writers (A3a)
export {
  DocumentNotFoundError,
  InvalidTransitionError,
  PeriodClosedError,
} from "./errors";
export { assertPeriodOpen } from "./period";
export { allocateNumber } from "./numbering";
export { saveDocumentContent } from "./content";
export { createDocument } from "./create";
export type { NewDocument } from "./create";
export { creditedAmount } from "./credits";
export { lockDocument, lockDocuments } from "./state";
export type { ContentInput, LineContent, TaxContent } from "./content";
export {
  applyTransition,
  restoreDocument,
  softDeleteDocument,
} from "./actions";
export { createDocumentLink, createDocumentLinks } from "./links";
export type { LinkInput } from "./links";
export {
  DocumentConflictError,
  InvalidContentError,
  InvalidLinkError,
} from "./errors";
export { updateDocumentHeader } from "./header";
export type { HeaderChanges } from "./header";
export { attachFile, detachFile } from "./attachments";
