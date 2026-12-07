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
export {
  ingestSourceRecord,
  isLegitimatelyUnmatched,
  resumeSourceRecord,
} from "./ingest";
export type { IngestOptions } from "./ingest";
export { linkDocumentToExpense, linkDocumentToInvoice } from "./link";
export { isUuid } from "./ids";
export { linkedTargetHasFile, storeAndAttachFile } from "./attach-file";
export type { AttachResult } from "./attach-file";
export type { Tx } from "./link";
export { findCanonicalMatch } from "./match";
export type { CanonicalMatch, MatchTarget } from "./match";
export { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
export { taxIdSql } from "./tax-id-sql";
export { listExceptions } from "./exceptions";
export type { ExceptionPeriod } from "./exceptions";
export { listDocuments } from "./list";
export { resolveFlag, confirmNoVat, raiseAmountMismatch } from "./flags";
export type { FlagAction, ResolveFlagResult } from "./flags";
export { markSourceRecordsDeleted } from "./delete-hook";
export { sourceRecordSchema } from "./types";
export type {
  DocumentRow,
  ExceptionKind,
  ExceptionRow,
  IngestOutcome,
  SourceRecord,
  SourceRecordInput,
} from "./types";
