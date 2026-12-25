import { createHash } from "crypto";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import {
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
  countryIntegrationSubmissions,
  documentFlags,
  inboundDocuments,
  INBOUND_DOCUMENT_DIRECTION,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
  DOCUMENT_FLAG_STATUS,
  organisations,
} from "@opentab/db/schema";
import type { Kind } from "@/lib/books";
import { db } from "@/lib/db";
import { DOCUMENT_READ_KINDS } from "./read-kinds";
import { SEND_UNCLEAR_CODE } from "@opentab/country-kit";
import { storeSourceFile } from "@/lib/expenses";
import type { AfterLink } from "./missing-vat";
import { canDraftWithRealRate, type DraftPlan } from "./draft-expense";
import { refreshStoredRowLocked } from "./refresh-stored-row";
import { ignoreStillUnmatched } from "./ignore-row";
import { linkDocumentToInvoice } from "./link";
import { withOrgLock } from "./lock";
import { findSubmittedInvoice } from "./match";
import { numberColumnsOf, storedIdentityOf } from "./stored-identity";
import { isTransmittedPurchase } from "./purchase";
import { settlePurchase, settleSourceReview } from "./settle-purchase";
import { settleSale } from "./settle-sale";
import {
  SOURCE_RECORD_KIND,
  sourceRecordSchema,
  type IngestOutcome,
  type SourceRecord,
  type SourceRecordInput,
} from "./types";

async function findExisting(orgId: string, record: SourceRecord) {
  const [row] = await db
    .select({ id: inboundDocuments.id, status: inboundDocuments.status })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, record.source),
        eq(inboundDocuments.externalRef, record.externalRef),
      ),
    );
  return row;
}

async function storeFile(orgId: string, record: SourceRecord) {
  if (!record.file) return null;
  const sha256 = createHash("sha256").update(record.file.buffer).digest("hex");
  const filePath = await storeSourceFile(
    orgId,
    sha256,
    record.file.buffer,
    record.file.name,
  );
  return {
    contentSha256: sha256,
    filePath,
    fileName: record.file.name,
    mimeType: record.file.mimeType,
    fileSize: record.file.buffer.length,
  };
}

async function insertRow(
  orgId: string,
  record: SourceRecord,
  ignoreReason?: string,
) {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) throw new Error("Organisation not found");

  const file = await storeFile(orgId, record);
  const [inserted] = await db
    .insert(inboundDocuments)
    .values({
      orgId,
      countryCode: org.countryCode ?? "GR",
      kind: record.kind,
      source: record.source,
      externalRef: record.externalRef,
      // The identity's bareNumber is the source's own, so it comes after the number columns.
      ...numberColumnsOf(record.documentNumber),
      ...storedIdentityOf(record, org.countryCode),
      amount: record.amount,
      sourceGrossAmount: record.sourceGrossAmount ?? null,
      selfAssessedVat: record.selfAssessedVat ?? null,
      bookedVat: record.bookedVat ?? null,
      reviewReason: record.reviewReason ?? null,
      currency: record.currency?.toUpperCase() ?? null,
      issueDate: record.issueDate,
      rawPayloadJson: record.rawPayload ?? null,
      fetchedAt: new Date(),
      ...(ignoreReason
        ? { status: INBOUND_DOCUMENT_STATUS.IGNORED, ignoreReason }
        : {}),
      ...file,
    })
    .onConflictDoNothing()
    .returning();
  return inserted;
}

export type StoredRow = NonNullable<Awaited<ReturnType<typeof insertRow>>>;

/**
 * Whether an own sale in `document` holds this MARK with a send that may still
 * be running or lost its answer: then the row waits for the next run. A
 * confirmed or cancelled send is settled, and a refused one holds nothing.
 */
async function ownSendUnclear(
  orgId: string,
  mark: string | null,
  documentKinds: readonly Kind[],
): Promise<boolean> {
  if (!documentKinds.includes("invoice")) return false;
  const rows = await db
    .select({
      status: countryIntegrationSubmissions.status,
      errorCode: countryIntegrationSubmissions.errorCode,
      attemptCount: countryIntegrationSubmissions.attemptCount,
      hasResponse: sql<boolean>`${countryIntegrationSubmissions.responseJson} is not null`,
    })
    .from(countryIntegrationSubmissions)
    .where(
      and(
        eq(countryIntegrationSubmissions.orgId, orgId),
        eq(countryIntegrationSubmissions.externalId, mark ?? ""),
        isNotNull(countryIntegrationSubmissions.documentId),
      ),
    );
  const S = COUNTRY_INTEGRATION_SUBMISSION_STATUS;
  const settled = (r: (typeof rows)[number]) =>
    r.status === S.CONFIRMED || r.status === S.CANCELLED;
  // The same reading as `sendOutcome`: a failure is unclear unless it was refused.
  const unclear = (r: (typeof rows)[number]) =>
    r.status === S.FAILED || r.status === S.FAILED_PERMANENT
      ? r.attemptCount > 0 &&
        (r.errorCode === SEND_UNCLEAR_CODE ||
          (r.errorCode === null && !r.hasResponse))
      : !settled(r);
  return rows.some(unclear) && !rows.some(settled);
}

/** Links a stored row to the invoice a submitted MARK names; null when the invoice is gone. */
async function linkSubmitted(
  orgId: string,
  row: StoredRow,
  invoiceId: string,
  documentKinds: readonly Kind[],
): Promise<IngestOutcome | null> {
  if (await ownSendUnclear(orgId, row.externalRef, documentKinds)) {
    return { kind: "unmatched", inboundDocumentId: row.id };
  }
  const linked = await db.transaction((tx) =>
    linkDocumentToInvoice(
      tx,
      orgId,
      row.id,
      invoiceId,
      INBOUND_DOCUMENT_LINK_METHOD.MARK,
      undefined,
      documentKinds,
    ),
  );
  return linked === "linked"
    ? { kind: "linked", inboundDocumentId: row.id, invoiceId }
    : null;
}

export interface IngestOptions {
  /**
   * Prepares the expense of an unmatched purchase instead of the default draft;
   * null when a person must decide. May throw `BuildError`; must be safe to run twice.
   */
  prepare?: (row: InboundDocument) => Promise<DraftPlan | null>;
  /**
   * Creates the external invoice for an unmatched issued record. Must be safe
   * to run twice and must never number, send or submit the invoice.
   */
  buildInvoice?: (row: InboundDocument) => Promise<{ invoiceId: string }>;
  /**
   * Creates the external credit note for an unmatched issued credit note.
   * Same rules as `buildInvoice`.
   */
  buildCreditNote?: (row: InboundDocument) => Promise<{ creditNoteId: string }>;
  /**
   * Runs in the link transaction with the expense locked, so a source can fill
   * in what the expense lacks.
   */
  afterLink?: AfterLink;
  /** Kinds stored in `document`; default `DOCUMENT_READ_KINDS`. */
  documentKinds?: readonly Kind[];
  /** Match and link as usual, but never draft. */
  manualOnly?: boolean;
  /** Store the row as IGNORED with this reason. */
  ignoreReason?: string;
  /**
   * Like `manualOnly`, but a row that matches nothing is stored as IGNORED with
   * this reason.
   */
  ignoreIfUnmatched?: string;
}

/**
 * An issued document becomes an invoice only in euro: the myDATA docs never say
 * amounts are always euro. No currency means euro.
 */
export function isEuroOrUnstated(currency: string | null): boolean {
  return currency === null || currency.toUpperCase() === "EUR";
}

async function hasOpenFlag(
  orgId: string,
  rowId: string,
  anyStatus = false,
): Promise<boolean> {
  const [flag] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, rowId),
        anyStatus
          ? undefined
          : eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    )
    .limit(1);
  return !!flag;
}

/**
 * Whether an UNMATCHED row is meant to stay that way: a credit note (unless
 * `buildsCreditNotes`), an open flag, or no real exchange rate. The sync repair
 * leaves these rows alone.
 */
export async function isLegitimatelyUnmatched(
  orgId: string,
  rowId: string,
  buildsCreditNotes = false,
): Promise<boolean> {
  const [row] = await db
    .select({
      kind: inboundDocuments.kind,
      source: inboundDocuments.source,
      direction: inboundDocuments.direction,
      currency: inboundDocuments.currency,
      issueDate: inboundDocuments.issueDate,
      rawPayloadJson: inboundDocuments.rawPayloadJson,
    })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, rowId), eq(inboundDocuments.orgId, orgId)),
    );
  if (!row) return true;
  if (row.kind === SOURCE_RECORD_KIND.CREDIT_NOTE && !buildsCreditNotes) {
    return true;
  }
  if (await hasOpenFlag(orgId, rowId)) return true;
  // A sale needs euro; a purchase is drafted in any currency with a rate.
  if (
    row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED &&
    !isTransmittedPurchase(row)
  ) {
    return !isEuroOrUnstated(row.currency);
  }
  return !(await canDraftWithRealRate(db, orgId, {
    currency: row.currency,
    issueDate: row.issueDate ?? new Date().toISOString().slice(0, 10),
  }));
}

/**
 * Stores one source record and links or drafts it. The same
 * `(source, externalRef)` returns `duplicate`, or `ignored` when the user
 * deleted the linked document.
 *
 * Ingests of one organisation take turns (`withOrgLock`), so two sources cannot
 * both draft an expense for one document. The record is validated before the
 * wait. Never issues or submits an invoice. A lock timeout throws `OrgLockTimeoutError` before anything is stored.
 */
export async function ingestSourceRecord(
  orgId: string,
  input: SourceRecordInput,
  options: IngestOptions = {},
): Promise<IngestOutcome> {
  const record = sourceRecordSchema.parse(input);
  return withOrgLock(orgId, () => ingestLocked(orgId, record, options));
}

async function ingestLocked(
  orgId: string,
  record: SourceRecord,
  options: IngestOptions,
): Promise<IngestOutcome> {
  const existing = await findExisting(orgId, record);
  if (existing) {
    if (existing.status === INBOUND_DOCUMENT_STATUS.IGNORED) {
      return { kind: "ignored", inboundDocumentId: existing.id };
    }
    await refreshStoredRowLocked(orgId, existing.id, record, options);
    return { kind: "duplicate", inboundDocumentId: existing.id };
  }

  const inserted = await insertRow(orgId, record, options.ignoreReason);
  if (!inserted) {
    // Lost a race with a parallel ingest of the same record.
    const raced = await findExisting(orgId, record);
    if (!raced) throw new Error("Source record insert failed");
    return { kind: "duplicate", inboundDocumentId: raced.id };
  }

  if (options.ignoreReason) {
    return { kind: "ignored", inboundDocumentId: inserted.id };
  }

  return settleStoredRow(orgId, inserted, options);
}

/**
 * Matches a stored row (with its amount and date) against what the user has
 * (link or flag), then drafts. The caller holds the organisation's lock.
 */
export async function settleStoredRow(
  orgId: string,
  row: StoredRow,
  options: IngestOptions = {},
): Promise<IngestOutcome> {
  // A record with a stored review reason is never handled by a machine.
  if (row.reviewReason !== null) return settleSourceReview(orgId, row, options);
  // The tax office returns an invoice OpenTab sent: link it, not a new document.
  if (row.kind !== SOURCE_RECORD_KIND.CREDIT_NOTE) {
    const documentKinds = options.documentKinds ?? DOCUMENT_READ_KINDS;
    const invoiceId = await findSubmittedInvoice(
      db,
      orgId,
      row.externalRef,
      documentKinds,
    );
    if (invoiceId) {
      const outcome = await linkSubmitted(orgId, row, invoiceId, documentKinds);
      if (outcome) return outcome;
    }
  }
  if (row.direction !== INBOUND_DOCUMENT_DIRECTION.SALE) {
    return settlePurchase(orgId, row, options);
  }
  return settleSale(orgId, row, options);
}

/**
 * Finishes a stored row that is still UNMATCHED with no target (for example
 * after a crash between insert and link); null when it is not in that state.
 *
 * Reads the row again inside the lock, so of two parallel resumes the second
 * finds it linked. The link step claims the row only while UNMATCHED, so a row
 * the user ignored stays ignored.
 */
export async function resumeSourceRecord(
  orgId: string,
  rowId: string,
  options: IngestOptions = {},
): Promise<IngestOutcome | null> {
  return withOrgLock(orgId, () => resumeLocked(orgId, rowId, options));
}

async function resumeLocked(
  orgId: string,
  rowId: string,
  options: IngestOptions,
): Promise<IngestOutcome | null> {
  const [row] = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, rowId), eq(inboundDocuments.orgId, orgId)),
    );
  if (
    !row ||
    row.status !== INBOUND_DOCUMENT_STATUS.UNMATCHED ||
    row.matchedExpenseId ||
    row.matchedInvoiceId ||
    row.matchedCreditNoteId ||
    row.documentId
  ) {
    return null;
  }
  // A flag of any status means a person has been or is being asked.
  if (await hasOpenFlag(orgId, row.id, true)) return null;
  return settleStoredRow(orgId, row, options);
}
