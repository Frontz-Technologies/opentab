/**
 * Documents module — ingests normalised source records (tax-authority or
 * mailbox documents) into `inbound_document`, links them to existing
 * expenses and invoices, drafts expenses for unmatched received records,
 * raises flags on conflicts and lists exceptions.
 *
 * Records are only read and linked. Nothing here issues an invoice or
 * submits anything to a tax system, and there is no network access.
 *
 * @example
 *   import { ingestSourceRecord, listExceptions } from "@/lib/documents";
 *
 *   const outcome = await ingestSourceRecord(orgId, record);
 *   if (outcome.kind === "flagged") notify(outcome.flagIds);
 */
export { ingestSourceRecord } from "./ingest";
export { findCanonicalMatch } from "./match";
export type { CanonicalMatch, MatchTarget } from "./match";
export { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
export { listExceptions } from "./exceptions";
export type { ExceptionPeriod } from "./exceptions";
export { searchDocuments, cleanSearchQuery, MAX_QUERY_LENGTH } from "./search";
export type { SearchOptions, SearchResult } from "./search";
export { listDocuments, countDocuments } from "./list";
export type { DocumentDirection, DocumentFilters } from "./list-filters";
export { describeExceptions, describeGroups } from "./describe-exceptions";
export type { ExceptionView } from "./describe-exceptions";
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
} from "./draft-source-record";
export type { DocumentBadge } from "./badges";
export { resolveFlag, confirmNoVat } from "./flags";
export type { FlagAction, ResolveFlagResult } from "./flags";
export { markSourceRecordsDeleted } from "./delete-hook";
export { sourceRecordSchema } from "./types";
export type {
  DocumentRow,
  ExceptionKind,
  ExceptionRow,
  FlagDetail,
  IngestOutcome,
  SourceRecord,
  SourceRecordInput,
} from "./types";
