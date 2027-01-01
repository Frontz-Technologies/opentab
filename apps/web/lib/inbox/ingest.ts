import { and, eq, sql } from "drizzle-orm";
import {
  documentFlags,
  fiscalPeriods,
  inboxItems,
  INBOX_ITEM_DIRECTION,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
  type InboxItem,
  DOCUMENT_FLAG_STATUS,
  organisations,
} from "@opentab/db/schema";
import { companyToday } from "./company-day";
import { closedPeriodsOn, orgCurrencyOf } from "@/lib/books";
import type { Db } from "@opentab/db";
import { inOrg } from "@/lib/tenancy";
import { safeExtension } from "@/lib/storage";
import { uploadFile } from "@/lib/files";
import type { AfterLink } from "./missing-vat";
import { hasRealRate, type DraftPlan } from "./draft-expense";
import { refreshStoredRowLocked } from "./refresh-stored-row";
import { linkRowToSaleDocument } from "./link";
import { withOrgLock } from "./lock";
import { findSubmittedInvoice } from "./match";
import { pdfStateAtIntake } from "./stored-payload";
import { numberColumnsOf, storedIdentityOf } from "./stored-identity";
import { isTransmittedPurchase } from "./purchase";
import { settlePurchase, settleSourceReview } from "./settle-purchase";
import { settleSale } from "./settle-sale";
import { damagedRows, dropOpenFlags, isDamagedRow } from "./damaged";
import {
  SOURCE_RECORD_KIND,
  sourceRecordSchema,
  type IngestOutcome,
  type SourceRecord,
  type SourceRecordInput,
} from "./types";
import { documentKindOf, isCredit } from "./document-kind";

async function findExisting(db: Db, orgId: string, record: SourceRecord) {
  const [row] = await db
    .select({
      id: inboxItems.id,
      status: inboxItems.status,
      documentId: inboxItems.documentId,
      reviewReason: inboxItems.reviewReason,
    })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.source, record.source),
        eq(inboxItems.externalRef, record.externalRef),
      ),
    );
  return row;
}

async function storeFile(orgId: string, record: SourceRecord) {
  if (!record.file) return null;
  const { id } = await uploadFile((fn) => inOrg({ orgId }, fn), orgId, {
    bytes: record.file.buffer,
    name: record.file.name,
    mime: record.file.mimeType,
    ext: safeExtension(record.file.name),
  });
  return { fileId: id };
}

type StoredFile = Awaited<ReturnType<typeof storeFile>>;

async function insertRow(
  db: Db,
  orgId: string,
  record: SourceRecord,
  file: StoredFile,
  ignoreReason?: string,
  damagedId?: string,
) {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) throw new Error("Organisation not found");

  const values = {
    orgId,
    kind: documentKindOf(record.direction, record.kind),
    isReceipt: record.kind === SOURCE_RECORD_KIND.RECEIPT,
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
    pdfState: pdfStateAtIntake(record.source, record.rawPayload),
    fetchedAt: new Date(),
    ...(ignoreReason
      ? { status: INBOX_ITEM_STATUS.IGNORED, ignoreReason }
      : {}),
    ...file,
  };
  // In one transaction, so a damaged row is gone only once the record stands.
  return db.transaction(async (tx) => {
    // Its cards were about a record nobody had read, and would keep this one
    // from being linked. The read raises its own.
    if (damagedId) await dropOpenFlags(tx, orgId, damagedId);
    const [inserted] = await tx
      .insert(inboxItems)
      .values(values)
      .onConflictDoUpdate({
        target: [inboxItems.orgId, inboxItems.source, inboxItems.externalRef],
        // A cancellation stored on the damaged row stays.
        set: {
          ...values,
          rawPayloadJson: sql`coalesce(excluded.raw_payload_json, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object('cancelledByMark', ${inboxItems.rawPayloadJson} ->> 'cancelledByMark'))`,
        },
        setWhere: damagedRows(),
      })
      .returning();
    return inserted;
  });
}

export type StoredRow = NonNullable<Awaited<ReturnType<typeof insertRow>>>;

/** Links a stored row to the invoice a submitted MARK names; null when the invoice is gone. */
async function linkSubmitted(
  db: Db,
  orgId: string,
  row: StoredRow,
  invoiceId: string,
): Promise<IngestOutcome | null> {
  const linked = await db.transaction((tx) =>
    linkRowToSaleDocument(tx, orgId, {
      kind: "invoice",
      rowId: row.id,
      documentId: invoiceId,
      method: INBOX_ITEM_LINK_METHOD.MARK,
    }),
  );
  return linked === "linked"
    ? { kind: "linked", inboxItemId: row.id, invoiceId }
    : null;
}

export interface IngestOptions {
  /**
   * Prepares the expense of an unmatched purchase instead of the default draft;
   * null when a person must decide. May throw `BuildError`; must be safe to run twice.
   */
  prepare?: (row: InboxItem) => Promise<DraftPlan | null>;
  /**
   * Creates the external invoice for an unmatched issued record. Must be safe
   * to run twice and must never number, send or submit the invoice.
   */
  buildInvoice?: (row: InboxItem) => Promise<{ invoiceId: string }>;
  /**
   * Creates the external credit note for an unmatched issued credit note.
   * Same rules as `buildInvoice`.
   */
  buildCreditNote?: (row: InboxItem) => Promise<{ creditNoteId: string }>;
  /**
   * Runs in the link transaction with the expense locked, so a source can fill
   * in what the expense lacks.
   */
  afterLink?: AfterLink;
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
 * An issued document becomes an invoice only in euro. The myDATA mapper states
 * euro for a record that names none; a row stored without one waits for a person.
 */
export function isStatedEuro(currency: string | null): boolean {
  return currency?.toUpperCase() === "EUR";
}

async function hasOpenFlag(
  db: Db,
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
        eq(documentFlags.inboxItemId, rowId),
        anyStatus
          ? undefined
          : eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    )
    .limit(1);
  return !!flag;
}

async function inClosedPeriod(
  db: Db,
  orgId: string,
  date: string,
): Promise<boolean> {
  const [hit] = await db
    .select({ id: fiscalPeriods.id })
    .from(fiscalPeriods)
    .where(closedPeriodsOn(orgId, date))
    .limit(1);
  return !!hit;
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
  const known = await inOrg({ orgId }, (db) =>
    unmatchedOnPurpose(db, orgId, rowId, buildsCreditNotes),
  );
  if (typeof known === "boolean") return known;
  return !(await hasRealRate(known.base, known.record));
}

/** What the row itself answers, or what is left to ask the exchange rate for. */
async function unmatchedOnPurpose(
  db: Db,
  orgId: string,
  rowId: string,
  buildsCreditNotes: boolean,
) {
  const [row] = await db
    .select({
      kind: inboxItems.kind,
      source: inboxItems.source,
      direction: inboxItems.direction,
      currency: inboxItems.currency,
      issueDate: inboxItems.issueDate,
      rawPayloadJson: inboxItems.rawPayloadJson,
      buildFailure: inboxItems.buildFailure,
    })
    .from(inboxItems)
    .where(and(eq(inboxItems.id, rowId), eq(inboxItems.orgId, orgId)));
  if (!row) return true;
  // Only a person can name who is owed, or fix an amount.
  if (
    row.buildFailure === "supplier_required" ||
    row.buildFailure === "too_many_decimals"
  ) {
    return true;
  }
  // Waits for a person to reopen the month; the sweep takes it up afterwards.
  if (row.issueDate && (await inClosedPeriod(db, orgId, row.issueDate))) {
    return true;
  }
  if (isCredit(row.kind) && !buildsCreditNotes) {
    return true;
  }
  if (await hasOpenFlag(db, orgId, rowId)) return true;
  // A sale needs euro; a purchase is drafted in any currency with a rate.
  if (
    row.source === INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED &&
    !isTransmittedPurchase(row)
  ) {
    return !isStatedEuro(row.currency);
  }
  return {
    base: await orgCurrencyOf(db, orgId),
    record: {
      currency: row.currency,
      issueDate: row.issueDate ?? (await companyToday(db, orgId)),
    },
  };
}

/**
 * Stores one source record and links or drafts it. The same
 * `(source, externalRef)` returns `duplicate`, or `ignored` when the user
 * deleted the linked document.
 *
 * Ingests of one organisation take turns (`withOrgLock`), so two sources cannot
 * both draft an expense for one document. The record is validated before the
 * wait. Never issues or submits an invoice.
 *
 * The file of a new record is stored before the turn, so a slow store holds
 * nobody up. A lock timeout (`OrgLockTimeoutError`) or a lost race writes no
 * row, and the file is left to the sweep.
 */
export async function ingestSourceRecord(
  orgId: string,
  input: SourceRecordInput,
  options: IngestOptions = {},
): Promise<IngestOutcome> {
  const record = sourceRecordSchema.parse(input);
  // A row is never removed, so a record known now is still known in the turn. A
  // damaged one is written over, so its file is stored like a new record's.
  const known = await inOrg({ orgId }, (db) => findExisting(db, orgId, record));
  const file =
    known && !isDamagedRow(known) ? null : await storeFile(orgId, record);
  return withOrgLock(orgId, () => ingestLocked(orgId, record, file, options));
}

async function ingestLocked(
  orgId: string,
  record: SourceRecord,
  file: StoredFile,
  options: IngestOptions,
): Promise<IngestOutcome> {
  const existing = await inOrg({ orgId }, (db) =>
    findExisting(db, orgId, record),
  );
  if (existing && !isDamagedRow(existing)) {
    if (existing.status === INBOX_ITEM_STATUS.IGNORED) {
      return { kind: "ignored", inboxItemId: existing.id };
    }
    await refreshStoredRowLocked(orgId, existing.id, record, options);
    return { kind: "duplicate", inboxItemId: existing.id };
  }

  const inserted = await inOrg({ orgId }, (db) =>
    insertRow(db, orgId, record, file, options.ignoreReason, existing?.id),
  );
  if (!inserted) {
    // Lost a race with a parallel ingest of the same record.
    const raced = await inOrg({ orgId }, (db) =>
      findExisting(db, orgId, record),
    );
    if (!raced) throw new Error("Source record insert failed");
    return { kind: "duplicate", inboxItemId: raced.id };
  }

  if (options.ignoreReason) {
    return { kind: "ignored", inboxItemId: inserted.id };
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
  if (!isCredit(row.kind)) {
    const outcome = await inOrg({ orgId }, async (db) => {
      const invoiceId = await findSubmittedInvoice(db, orgId, row.externalRef);
      return invoiceId ? linkSubmitted(db, orgId, row, invoiceId) : null;
    });
    if (outcome) return outcome;
  }
  if (row.direction !== INBOX_ITEM_DIRECTION.SALE) {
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
  const row = await inOrg({ orgId }, async (db) => {
    const [found] = await db
      .select()
      .from(inboxItems)
      .where(and(eq(inboxItems.id, rowId), eq(inboxItems.orgId, orgId)));
    if (
      !found ||
      found.status !== INBOX_ITEM_STATUS.UNMATCHED ||
      found.documentId
    ) {
      return null;
    }
    // A flag of any status means a person has been or is being asked.
    return (await hasOpenFlag(db, orgId, found.id, true)) ? null : found;
  });
  if (!row) return null;
  return settleStoredRow(orgId, row, options);
}
