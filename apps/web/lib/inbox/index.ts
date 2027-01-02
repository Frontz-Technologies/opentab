/**
 * Ingests source records into inbox_item, links them to bills and
 * invoices, and raises flags. Read and link only: nothing here issues an
 * invoice or submits anything to a tax system, and there is no network access.
 * Writes of
 * one org take turns. A connector must catch each record's error so a batch
 * goes on: ZodError is permanent, skip; OrgLockTimeoutError wrote no row,
 * retry later; any other error may follow a store, so retry and expect
 * `duplicate`.
 *
 * @example
 *   import { ingestSourceRecord, listExceptions } from "@/lib/inbox";
 *
 *   const outcome = await ingestSourceRecord(orgId, record);
 *   if (outcome.kind === "flagged") notify(outcome.flagIds);
 */
export { ingestSourceRecord } from "./ingest";
export {
  priceCorrection,
  documentOf,
  priceStoredRow,
  settleInTurn,
  type Pricing,
} from "./settle";
export { noteBuildFailure } from "./build-failure";
export {
  CANCEL_IN_PAYLOAD,
  cancelInTurn,
  cancelPending,
  decidingCard,
  flagCancelled,
} from "./cancel-source";
export type { IngestOptions } from "./ingest";
export {
  askUnstored,
  correctInTurn,
  type RefreshRecord,
} from "./refresh-stored-row";
export { lockRecordAndTarget } from "./link";
export { draftKeyFor, statedTotals } from "./draft-expense";
export { writeSourceSale } from "./source-sale";
export {
  linkCredit,
  parentsOfReferences,
  type CreditKind,
} from "./source-credits";
export { BuildError } from "./build-error";
export type { SourceBill } from "./source-bill";
export {
  getInboxDraft,
  linkInboxItemToBill,
  saveBillForInboxItem,
  matchingBill,
  waitingItemOfFile,
  linkWaitingCredit,
  giveCreditItsFile,
  type InboxBillInput,
  type InboxBillResult,
  type InboxDraft,
} from "./bill-inbox";
export {
  bookRecordForSupplier,
  planRecordWithoutSupplier,
} from "./record-supplier";
export { asksPaidOnDocumentDate } from "./paid-question";
export type { DraftPlan } from "./draft-expense";
export { isUuid } from "./ids";
export { attachSourceFile, linkedTargetHasFile } from "./attach-file";
export type { AttachResult } from "./attach-file";
export type { Tx } from "./link";
export type { AfterLink, PreparedVatFill } from "./missing-vat";
export { identityFromFields, identityOfRow } from "./identity";
export { reconcileDocument } from "./reconcile";
export { isExisting } from "./existing";
export { labelTargets } from "./label-targets";
export type { Decision, Difference, DocumentIdentity } from "./reconcile-types";
export { sameNumber, normalizeTaxId, contactNameKey } from "./normalize-number";
export { documentTaxIdKey } from "./tax-id-key";
export { billsOfSupplier } from "./same-bill";
export { withinDays } from "./date-window";
export { WINDOW_DAYS } from "./decide";
export { listExceptions, listInbox } from "./exceptions";
export { countExpenseIssues } from "./expense-issues";
export type { ExpenseIssueKind } from "./expense-issues";
export { documentIssueConditions } from "./document-issues";
export { getScorecard } from "./scorecard";
export type { Scorecard, ScorecardMonth } from "./scorecard";
export { sourceDateSql } from "./source-date";
export { searchDocuments, cleanSearchQuery } from "./search";
export { closeStaleDoubts, standingPayments } from "./payment-doubt";
export { escapeLike, foldSearchText, foldSql } from "@/lib/text-search";
export type { SearchOptions } from "./search";
export { describeExceptions } from "./describe-exceptions";
export type { ExceptionView } from "./describe-exceptions";
export type { CardTarget } from "./card-target";
export type { CardButton } from "./card-actions";
export { groupKey } from "./group-exceptions";
export {
  hasOpenAmountMismatch,
  isAmountLocked,
  lockingSource,
} from "./amount-lock";
export {
  createBillFromRecord,
  ignoreSourceRecord,
  planBillFromRecord,
} from "./draft-source-record";
export type { NotDraftableReason, PrepareFromRow } from "./draft-source-record";
export { resolveFlag, planFlagBill, FLAG_ACTIONS } from "./flags";
export { confirmNoVatWith } from "./confirm-no-vat";
export { raiseAmountMismatch } from "./amount-mismatch";
export type { CardSubject, FlagAction, ResolveFlagResult } from "./flags";
export { markSourceRecordsDeleted, updateRecordsAfterAct } from "./delete-hook";
export type { RowWrites } from "./ingest";
export { sourceRecordSchema } from "./types";
export { isDamagedRow, storeDamagedRecord } from "./damaged";
export { OrgLockTimeoutError, takeOrgTurn } from "./lock";
export { linkSentRecord } from "./link";
export { raiseNumberConflict } from "./create-flag";
export { stageSourceFile, countSourceFilesSince } from "./stage";
export type { StageInput, StageOutcome } from "./stage";
export { raiseTypedSuggestion } from "./typed-suggestion";
export {
  getStagedSource,
  setReadState,
  ignoreStagedSource,
  listNotInvoiceSources,
  listWaitingSources,
  claimUnsettledSources,
  releaseUnsettledTries,
  NOT_INVOICE_REASON,
} from "./staged";
export { completeSourceRecord, fileCurrencyOf } from "./complete";
export { classifyExtraction, usableFields } from "./classify-extraction";
export type { ReadRecord } from "./classify-extraction";
export { countOpenMailFiles } from "./read-counts";
export {
  saveIncompleteReading,
  savedPaidProof,
  savedPaymentQuote,
  savedTotal,
} from "./incomplete";
export { paidProofOf, saysStillOwed } from "./paid-proof";
export { storedReadState, READ_STATE } from "./read-state";
export type { StoredReadState } from "./read-state";
export type {
  ExceptionKind,
  ExceptionRow,
  FlagDetail,
  IngestOutcome,
  SourceRecordInput,
  SourceReviewReason,
} from "./types";
export type { SourceChange } from "./bill-source";
export { companyToday, companyZone } from "./company-day";
export { pdfLinkOf } from "./stored-payload";
export { settleableRows } from "./settleable";
