import { createHash } from "crypto";
import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  inboundDocuments,
  INBOUND_DOCUMENT_DIRECTION,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { storeSourceFile } from "@/lib/expenses";
import type { AfterLink } from "./missing-vat";
import { canDraftWithRealRate, type DraftPlan } from "./draft-expense";
import { createFlag } from "./create-flag";
import { refreshStoredRowLocked } from "./refresh-stored-row";
import { ignoreStillUnmatched } from "./ignore-row";
import { linkSale } from "./link-sale";
import { withOrgLock } from "./lock";
import { findCanonicalMatch, findSubmittedInvoice } from "./match";
import type { Difference } from "./reconcile-types";
import { numberColumnsOf, storedIdentityOf } from "./stored-identity";
import { isTransmittedPurchase } from "./purchase";
import { settleCreditNote } from "./settle-credit-note";
import { settlePurchase, settleSourceReview } from "./settle-purchase";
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

const FLAG_KIND_BY_MATCH = {
  possible_duplicate: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
  amount_mismatch: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
  number_conflict: DOCUMENT_FLAG_KIND.NUMBER_CONFLICT,
} as const;

export type StoredRow = NonNullable<Awaited<ReturnType<typeof insertRow>>>;

type InvoiceLink = {
  target: { type: "invoice"; id: string };
  method: string;
  orgCountryCode?: string | null;
};

/** Links a stored row to the invoice a sale or a submitted MARK names. */
async function applyLink(
  orgId: string,
  row: StoredRow,
  { target, method, orgCountryCode }: InvoiceLink,
): Promise<IngestOutcome | null> {
  const linked = await linkSale(
    orgId,
    row,
    target.id,
    method,
    // Only the exact-sale match carries it; a MARK link never reads it.
    orgCountryCode ?? null,
  );
  if (linked === "lost") return null;
  if (linked === "differs") {
    const flagId = await createFlag(
      orgId,
      DOCUMENT_FLAG_KIND.NUMBER_CONFLICT,
      target,
      { id: row.id, amount: row.amount ?? "0", bookedVat: row.bookedVat },
    );
    return { kind: "flagged", inboundDocumentId: row.id, flagIds: [flagId] };
  }
  return { kind: "linked", inboundDocumentId: row.id, invoiceId: target.id };
}

export interface IngestOptions {
  /**
   * Prepares the expense of an unmatched purchase record before it is
   * written, instead of the default one-item draft: it runs only when a draft
   * is needed, may throw `BuildError`, and returns null when a person must
   * decide. It must be safe to run twice for one row.
   */
  prepare?: (row: InboundDocument) => Promise<DraftPlan | null>;
  /**
   * Creates the external invoice for an unmatched issued record. Without it
   * an issued record stays unmatched. It must be safe to run twice for one
   * row, and it must never number, send or submit the invoice.
   */
  buildInvoice?: (row: InboundDocument) => Promise<{ invoiceId: string }>;
  /**
   * Creates the external credit note for an issued credit note record that
   * matches nothing. Without it a credit note stays unmatched. Same rules as
   * `buildInvoice`.
   */
  buildCreditNote?: (row: InboundDocument) => Promise<{ creditNoteId: string }>;
  /**
   * Runs in the transaction of an automatic link to an expense, with the
   * expense locked, so a source can fill in what the expense lacks.
   */
  afterLink?: AfterLink;
  /** Match and link as usual, but never draft: the row stays unmatched. */
  manualOnly?: boolean;
  /** Store the row as IGNORED with this reason; nothing else happens. */
  ignoreReason?: string;
  /**
   * Match, link and flag as usual, but when nothing matches store the row as
   * IGNORED with this reason instead of drafting or leaving it unmatched.
   */
  ignoreIfUnmatched?: string;
}

/**
 * An issued document becomes an invoice only in euro. The myDATA
 * documentation says the rate is the one "against euro" but never says the
 * amounts are always euro, so a document in another currency stays unmatched
 * for a person to see, like an unsupported currency on the received side.
 * No currency means euro (the default of the format).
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
 * Whether an UNMATCHED row is meant to stay that way: a credit note, a row
 * with an open flag, or one that cannot be drafted at a real exchange rate.
 * The repair step of a sync leaves exactly these rows alone. A caller that
 * builds credit notes (`buildsCreditNotes`) does not count them as such.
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
  // A sale becomes an invoice only in euro; a purchase is drafted like a
  // received document, in any currency with a rate.
  if (
    row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED &&
    !isTransmittedPurchase(row)
  ) {
    return !isEuroOrUnstated(row.currency);
  }
  return !(await canDraftWithRealRate(orgId, {
    currency: row.currency,
    issueDate: row.issueDate ?? new Date().toISOString().slice(0, 10),
  }));
}

/**
 * Stores one source record and links or drafts it. Calling it again with the
 * same `(source, externalRef)` returns `duplicate`, or `ignored` when the
 * user deleted the linked document. Nothing here issues or submits an
 * invoice: transmitted records are only linked to existing invoices.
 *
 * The draft expense is prepared first (FX rate and number use their own
 * connections), then the claim of the row, the expense insert and the link are
 * one transaction: a crash leaves the row UNMATCHED and no draft, which
 * `listExceptions` reports.
 *
 * Ingests of one organisation take turns (`withOrgLock`), so two sources
 * cannot both draft an expense for the same document. The record is checked
 * before the wait, so a bad one stores nothing. When the turn does not come
 * in time it throws `OrgLockTimeoutError` before anything is stored; the
 * caller can run the whole record again.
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

/** The source row as a flag stores it, with what differs when the decision was a review. */
function flagDoc(
  row: StoredRow,
  match: { differences?: Difference[] } | { kind: string },
) {
  return {
    id: row.id,
    amount: row.amount ?? "0",
    bookedVat: row.bookedVat,
    ...("differences" in match && { differences: match.differences }),
  };
}

/**
 * Everything after the row is stored: match against what the user already
 * has (link, or raise a flag), then draft. Shared by a fresh ingest, a stored
 * file that is read later (`completeSourceRecord`) and the repair of a row
 * that a crash left half-finished, so each is matched and flagged exactly like
 * a new one before anything is drafted. The caller holds the organisation's
 * lock. The row must hold the amount and date.
 */
export async function settleStoredRow(
  orgId: string,
  row: StoredRow,
  options: IngestOptions = {},
): Promise<IngestOutcome> {
  // A record with a stored review reason is never matched, linked or drafted
  // by a machine.
  if (row.reviewReason !== null) return settleSourceReview(orgId, row, options);
  if (row.direction === INBOUND_DOCUMENT_DIRECTION.SALE) {
    return settleSale(orgId, row, options);
  }
  // The invoice OpenTab itself sent under this MARK comes back as a purchase
  // record of the tax office: it is that invoice, not a new expense.
  if (row.kind !== SOURCE_RECORD_KIND.CREDIT_NOTE) {
    const invoiceId = await findSubmittedInvoice(orgId, row.externalRef);
    if (invoiceId) {
      const outcome = await applyLink(orgId, row, {
        target: { type: "invoice", id: invoiceId },
        method: INBOUND_DOCUMENT_LINK_METHOD.MARK,
      });
      if (outcome) return outcome;
    }
  }
  return settlePurchase(orgId, row, options);
}

/**
 * A sale the tax office holds: a credit note takes its own path; an invoice is
 * linked to the invoice it is, flagged for a person, ignored, or built as an
 * external invoice.
 */
async function settleSale(
  orgId: string,
  row: StoredRow,
  options: IngestOptions,
): Promise<IngestOutcome> {
  if (row.kind === SOURCE_RECORD_KIND.CREDIT_NOTE) {
    return settleCreditNote(orgId, row, options);
  }
  const match = await findCanonicalMatch(orgId, row.id);
  if (match.kind === "linked" && match.target.type === "invoice") {
    const { target, method, orgCountryCode } = match;
    const outcome = await applyLink(orgId, row, {
      target,
      method,
      orgCountryCode,
    });
    if (outcome) return outcome;
    // The target vanished between match and link: treat the record as unmatched.
  }
  if (
    match.kind === "possible_duplicate" ||
    match.kind === "amount_mismatch" ||
    match.kind === "number_conflict"
  ) {
    const flagId = await createFlag(
      orgId,
      FLAG_KIND_BY_MATCH[match.kind],
      match.target,
      flagDoc(row, match),
    );
    return { kind: "flagged", inboundDocumentId: row.id, flagIds: [flagId] };
  }
  if (options.ignoreIfUnmatched) {
    await ignoreStillUnmatched(orgId, row.id, options.ignoreIfUnmatched);
    return { kind: "ignored", inboundDocumentId: row.id };
  }
  return buildIssued(row, options);
}

/** A sale the tax office holds: built as an external invoice, in euro only. */
async function buildIssued(
  row: StoredRow,
  options: IngestOptions,
): Promise<IngestOutcome> {
  if (
    options.manualOnly ||
    !options.buildInvoice ||
    !isEuroOrUnstated(row.currency)
  ) {
    return { kind: "unmatched", inboundDocumentId: row.id };
  }
  const { invoiceId } = await options.buildInvoice(row);
  return { kind: "created_invoice", inboundDocumentId: row.id, invoiceId };
}

/**
 * Finishes a stored row that is still UNMATCHED with no target, for example
 * after a crash between the insert and the link. Returns null when the row is
 * not in that state. A flag that already exists is not raised twice.
 *
 * Runs in the organisation's turn (`withOrgLock`), like ingest, and reads the
 * row again inside it: of two parallel resumes the second finds the row
 * linked and returns null. The link step claims the row only while it is
 * still UNMATCHED, so a row the user ignored meanwhile stays ignored. Throws
 * `OrgLockTimeoutError` before anything changes when the turn does not come.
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
    row.matchedCreditNoteId
  ) {
    return null;
  }
  // A flag of any status means a person has been or is being asked.
  if (await hasOpenFlag(orgId, row.id, true)) return null;
  return settleStoredRow(orgId, row, options);
}
