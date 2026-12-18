/**
 * Documents module — ingests normalised source records (tax-authority or
 * mailbox documents) into `inbound_document`, links them to existing
 * expenses and invoices, drafts expenses for unmatched received records,
 * raises flags on conflicts and lists exceptions.
 *
 * Records are only read and linked. Nothing here issues an invoice or
 * submits anything to a tax system, and there is no network access.
 *
 * Ingests of one organisation take turns. A connector must catch the error
 * of each record on its own, so one failing record does not stop a batch:
 * a record the schema rejects (a ZodError) is permanent, so skip it; an
 * `OrgLockTimeoutError` stored nothing, so run the record again later.
 * Any other error may come after the record was stored: run it again and
 * expect `duplicate`.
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
  linkDocumentToCreditNote,
  linkDocumentToExpense,
  linkDocumentToInvoice,
  lockRecordAndTarget,
} from "./link";
export { draftKeyFor } from "./draft-expense";
export type { DraftPlan } from "./draft-expense";
export { isUuid } from "./ids";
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
export { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
export { taxIdSql } from "./tax-id-sql";
export { listExceptions, listInbox } from "./exceptions";
export {
  countExpenseIssues,
  expenseIssueCondition,
  listExpenseIssueKinds,
} from "./expense-issues";
export type { ExpenseIssueFilter, ExpenseIssueKind } from "./expense-issues";
export { getScorecard } from "./scorecard";
export type { Scorecard, ScorecardMonth } from "./scorecard";
export { sourceDateSql } from "./source-date";
export type { ExceptionPeriod } from "./exceptions";
export { listDocuments, countDocuments } from "./list";
export { searchDocuments, cleanSearchQuery, MAX_QUERY_LENGTH } from "./search";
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
  amountsChanged,
  hasOpenAmountMismatch,
  isAmountEditBlocked,
  isAmountLocked,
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
export { resolveFlag, confirmNoVat, raiseAmountMismatch } from "./flags";
export type { FlagAction, ResolveFlagResult } from "./flags";
export { markSourceRecordsDeleted, releaseSourceRecords } from "./delete-hook";
export { SOURCE_REVIEW_REASON, sourceRecordSchema } from "./types";
export { NestedOrgLockError, OrgLockTimeoutError } from "./lock";
export { stageSourceFile, countSourceFilesSince } from "./stage";
export type { StageInput, StageOutcome } from "./stage";
export {
  getStagedSource,
  setReadState,
  ignoreStagedSource,
  importNotInvoice,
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
export { completeSourceRecord } from "./complete";
export type { CompleteOutcome } from "./complete";
export { classifyExtraction, usableFields } from "./classify-extraction";
export type {
  Classification,
  ReadRecord,
  UsableFields,
} from "./classify-extraction";
export { countOpenMailFiles } from "./read-counts";
export { saveIncompleteReading, savedTotal } from "./incomplete";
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
