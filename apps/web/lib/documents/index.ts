/**
 * Ingests source records into inbound_document, links them to expenses and
 * invoices, and raises flags. Read and link only: nothing here issues an
 * invoice or submits anything to a tax system, and there is no network access.
 * Ingests of
 * one org take turns. A connector must catch each record's error so a batch
 * goes on: ZodError is permanent, skip; OrgLockTimeoutError stored nothing,
 * retry later; any other error may follow a store, so retry and expect
 * `duplicate`.
 *
 * @example
 *   import { ingestSourceRecord, listExceptions } from "@/lib/documents";
 *
 *   const outcome = await ingestSourceRecord(orgId, record);
 *   if (outcome.kind === "flagged") notify(outcome.flagIds);
 */
export {
  ingestSourceRecord,
  isLegitimatelyUnmatched,
  resumeSourceRecord,
} from "./ingest";
export type { IngestOptions } from "./ingest";
export { refreshStoredRow } from "./refresh-stored-row";
export {
  linkDocumentToExpense,
  linkRowToSaleDocument,
  lockRecordAndTarget,
} from "./link";
export { draftKeyFor } from "./draft-expense";
export { prepareBillOfRow } from "./settle-purchase";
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
  type NamedSupplier,
} from "./record-supplier";
export { asksPaidOnDocumentDate } from "./paid-question";
export type { DraftPlan } from "./draft-expense";
export { isUuid } from "./ids";
export { isBill } from "./bill-candidates";
export { linkedTargetHasFile, storeAndAttachFile } from "./attach-file";
export type { AttachResult } from "./attach-file";
export type { Tx } from "./link";
export { lockExpenseWithMissingVat } from "./missing-vat";
export type { AfterLink, PreparedVatFill } from "./missing-vat";
export { diffIdentities } from "./differences";
export {
  identityFromFields,
  identityOfExpense,
  identityOfRow,
} from "./identity";
export { reconcileDocument } from "./reconcile";
export { applyReconciled } from "./apply";
export { applyChecked, isExisting } from "./apply-checked";
export type { CheckedResult } from "./apply-checked";
export { labelTargets } from "./label-targets";
export type { TargetLabel } from "./label-targets";
export type {
  ApplyOptions,
  ApplyResult,
  ReconciledDoc,
  WriteFailure,
} from "./apply";
export { sameDecision } from "./same-decision";
export type {
  Decision,
  Difference,
  DocumentIdentity,
  Target,
} from "./reconcile-types";
export type { MatchTarget } from "./match";
export { sameNumber, normalizeTaxId, contactNameKey } from "./normalize-number";
export { documentTaxIdKey } from "./tax-id-key";
export { billsOfSupplier } from "./same-bill";
export { withinDays } from "./date-window";
export { WINDOW_DAYS } from "./decide";
export { listExceptions, listInbox } from "./exceptions";
export { countExpenseIssues, expenseIssueCondition } from "./expense-issues";
export type { ExpenseIssueFilter, ExpenseIssueKind } from "./expense-issues";
export { documentIssueConditions } from "./document-issues";
export { getScorecard } from "./scorecard";
export type { Scorecard, ScorecardMonth } from "./scorecard";
export { sourceDateSql } from "./source-date";
export type { ExceptionPeriod } from "./exceptions";
export { listDocuments, countDocuments } from "./list";
export { searchDocuments, cleanSearchQuery, MAX_QUERY_LENGTH } from "./search";
export { standingPayments } from "./payment-doubt";
export { escapeLike, foldSearchText, foldSql } from "@/lib/text-search";
export type { SearchOptions, SearchResult } from "./search";
export type { DocumentDirection, DocumentFilters } from "./list-filters";
export { describeExceptions, describeGroups } from "./describe-exceptions";
export type { ExceptionView } from "./describe-exceptions";
export type { CardButton } from "./card-actions";
export {
  groupExceptions,
  groupKey,
  TODO_GROUP_LIMIT,
} from "./group-exceptions";
export type {
  ExceptionGroup,
  GroupKey,
  KnownFlagKind,
} from "./group-exceptions";
export {
  hasOpenAmountMismatch,
  isAmountLocked,
  lockingSource,
} from "./amount-lock";
export {
  createExpenseFromSourceRecord,
  ignoreSourceRecord,
} from "./draft-source-record";
export type {
  CreateFromSourceResult,
  NotDraftableReason,
  PrepareFromRow,
} from "./draft-source-record";
export type { DocumentBadge } from "./badges";
export { resolveFlag, confirmNoVat } from "./flags";
export { raiseAmountMismatch } from "./amount-mismatch";
export type { ConfirmNoVatResult } from "./confirm-no-vat";
export type { FlagAction, ResolveFlagResult } from "./flags";
export {
  markSourceRecordsDeleted,
  releaseSourceRecords,
  updateRecordsAfterAct,
} from "./delete-hook";
export { SOURCE_REVIEW_REASON, sourceRecordSchema } from "./types";
export { NestedOrgLockError, OrgLockTimeoutError } from "./lock";
export { stageSourceFile, countSourceFilesSince } from "./stage";
export { raiseTypedSuggestion } from "./typed-suggestion";
export type { StageInput, StageOutcome } from "./stage";
export {
  getStagedSource,
  setReadState,
  ignoreStagedSource,
  listNotInvoiceSources,
  listWaitingSources,
  claimUnsettledSources,
  markSourceSettled,
  releaseUnsettledTries,
  NOT_INVOICE_REASON,
} from "./staged";
export {
  claimExpiredNotInvoiceFile,
  listOrgsWithExpiredFiles,
  restoreExpiredFile,
} from "./expire-files";
export { completeSourceRecord, fileCurrencyOf } from "./complete";
export type { CompleteOutcome } from "./complete";
export { classifyExtraction, usableFields } from "./classify-extraction";
export type {
  Classification,
  ReadRecord,
  UsableFields,
} from "./classify-extraction";
export { countOpenMailFiles } from "./read-counts";
export {
  saveIncompleteReading,
  savedPaidProof,
  savedPaymentQuote,
  savedTotal,
} from "./incomplete";
export { paidProofOf, proofQuoteOf, saysStillOwed } from "./paid-proof";
export { readStateOf, storedReadState, READ_STATE } from "./read-state";
export type { ReadState, StoredReadState } from "./read-state";
export type {
  DocumentRow,
  ExceptionKind,
  ExceptionRow,
  FlagDetail,
  IngestOutcome,
  SourceRecord,
  SourceRecordInput,
  SourceReviewReason,
} from "./types";
export type { SourceChange } from "./source-overwrite";
