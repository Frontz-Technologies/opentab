/**
 * Booked-record rules: money, totals and rounding, document kinds, the
 * action map and unit codes.
 *
 * Errors and transactions: every write runs in the caller's transaction and a
 * refusal throws a typed error (PeriodClosedError, InvalidContentError,
 * InvalidLinkError, InvalidTransitionError, DocumentConflictError, ...). A caller
 * that catches an error and goes on (a sync that skips one row) wraps each write
 * in `tx.transaction()`, so that the rows written before the error are rolled
 * back with it and the outer transaction stays usable. A dry run is a write
 * whose transaction is rolled back; it changes nothing, numbers included.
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

// money and totals
export { Money, minorUnits, roundAmount, sumAmounts } from "./money";
export {
  computeDocument,
  InvalidTotalsInputError,
  totalsFromRows,
} from "./totals";
export { quoteFigures } from "./quote-figures";
export { normalizeDocumentNumber, numberColumns } from "./document-number";
export {
  formatInvoiceNumber,
  renderInvoiceNumberPattern,
} from "./number-format";
export type { QuoteFigures, QuoteFigureInput } from "./quote-figures";
export type {
  ComputedLine,
  ComputedTax,
  DocumentTaxInput,
  LineInput,
  TaxInput,
  TaxType,
  Totals,
} from "./totals";

// kinds, action map and unit codes
export {
  CREDIT_KINDS,
  DIRECTION,
  KINDS,
  LINK_PAIRS,
  SIGN,
  TYPE_CODE,
  canLink,
  KIND_STATUSES,
} from "./kinds";
export type { Kind, LinkType } from "./kinds";
export { ACTIONS, allowedActions, resolveAction } from "./transitions";
export type { ActionEntry, ActionName, DocState } from "./transitions";
export { UNIT_CODES, isServiceUnit, unitCodeFor, unitWord } from "./units";
export type { UnitCode } from "./units";

// writers
export {
  BaseCurrencyChangedError,
  DocumentNotFoundError,
  InvalidTransitionError,
  PayerPeriodClosedError,
  PeriodClosedError,
  PeriodOverlapError,
} from "./errors";
export {
  assertPeriodOpen,
  closedPeriodsOn,
  closePeriod,
  listPeriods,
  reopenPeriod,
  type Period,
  lockPeriods,
} from "./period";
export { createDocument, createDocumentOnce, defaultDueDate } from "./create";
export { createSale } from "./create-sale";
export { convertQuote } from "./convert-quote";
export { assertVersion, nextUpdatedAt, versionOf } from "./version";
export {
  canonicalCounterparty,
  counterpartyPreview,
  withContactCountry,
} from "./counterparty";
export {
  issueDatesOf,
  linksOf,
  storedContent,
  storedDocument,
  storedLines,
  taxBreakdownOf,
} from "./read";
export type { NewDocument } from "./create";
export {
  allowedActionsFor,
  lockDocument,
  lockDocuments,
  lockExistingDocuments,
  lockPayments,
} from "./state";
export { firstNonPositiveQuantity, MAX_LINES } from "./content";
export { contentOf } from "./echo";
export type { ContentInput, LineContent, TaxContent } from "./content";
export {
  applyTransition,
  restoreDocument,
  softDeleteDocument,
} from "./actions";
export {
  createDocumentLink,
  createDocumentLinks,
  setCreditLinks,
} from "./links";
export type { LinkInput, StoredLink } from "./links";

// payments and balance
export { recordPayment, voidPayment } from "./payments";
export { PaymentRefusedError } from "./errors";
export type { ContentErrorCode, LinkErrorCode, PaymentRefusal } from "./errors";
export {
  creditedSql,
  fullyCreditedSql,
  openBalance,
  openBalanceSql,
  paymentState,
  balanceOf,
} from "./balance";
export {
  BOOKED_KINDS,
  COUNTED_STATUSES,
  PURCHASE_KINDS,
  REVENUE_KINDS,
} from "./basis";
export {
  DocumentConflictError,
  InvalidContentError,
  InvalidLinkError,
  ReplayedDocumentError,
} from "./errors";
export { updateDocument } from "./update";
export type { HeaderChanges } from "./update";
export {
  assertFileFree,
  assertNoHolder,
  attachFile,
  detachFile,
} from "./attachments";
export { creditedAmount, linkAmount } from "./credits";
export { frozenCounterparty, refreshCounterpartyCountry } from "./counterparty";
export { hasSupplier, orgCurrencyOf } from "./input";
export { createBill } from "./create-bill";
export {
  mergeBills,
  typedPaymentAMergeVoids,
  type MovedPayment,
} from "./merge-bills";
export type { ConfirmedPayments } from "./merge-bills";
export { recordAutomaticPayment } from "./automatic-payment";
export type { AutoProof, PaymentChange } from "./automatic-payment";
export { FileGoneError, FileInUseError } from "./errors";
export { lockBillPayments, payInFull, updateBill } from "./paid-on";
export { voidBill } from "./void-bill";
export { searchDocuments, searchQuery } from "./search";
export type { SearchInput, SearchRow } from "./search";
export { InvalidSearchError } from "./errors";

// numbering series settings
export { DEFAULT_PREFIX, nextNumber } from "./numbering";
export type { SeriesFormat } from "./numbering";
export { readSeries, saveSeries } from "./series-settings";
export type { SeriesFields } from "./series-settings";
export { orgHasRecords } from "./records";
