import { and, eq, sql } from "drizzle-orm";
import {
  inboxItems,
  INBOX_ITEM_STATUS,
  type InboxItem,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { inOrg } from "@/lib/tenancy";
import { safeExtension } from "@/lib/storage";
import { uploadFile } from "@/lib/files";
import type { AfterLink } from "./missing-vat";
import type { SourceBill } from "./source-bill";
import type { SourceSale } from "./source-sale";
import type { RefreshRecord } from "./refresh-stored-row";
import { takeOrgTurn } from "./lock";
import { pdfStateAtIntake } from "./stored-payload";
import { numberColumnsOf, storedIdentityOf } from "./stored-identity";
import { damagedRows, dropOpenFlags, isDamagedRow } from "./damaged";
import {
  SOURCE_RECORD_KIND,
  sourceRecordSchema,
  type IngestOutcome,
  type SourceRecord,
  type SourceRecordInput,
} from "./types";
import { documentKindOf } from "./document-kind";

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
  { ignoreReason, manualOnly = false }: IngestOptions,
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
    paidOnSpot: record.paidOnSpot ?? null,
    creditParkReason: record.creditParkReason ?? null,
    manualOnly,
    toBeSettled: true,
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

export interface IngestOptions {
  /**
   * Reads the bill of an unmatched purchase, used instead of the default draft;
   * null when a person must decide. May throw `BuildError`; must be safe to run twice.
   */
  prepare?: (row: InboxItem) => Promise<SourceBill | null>;
  /**
   * Reads an unmatched issued invoice or credit note as the external sale to write.
   * Nothing numbers, sends or submits it. May throw `BuildError`.
   */
  readSale?: (row: InboxItem) => SourceSale;
  /**
   * Runs in the link transaction with the expense locked, so a source can fill
   * in what the expense lacks.
   */
  afterLink?: AfterLink;
  /**
   * Answers an own sent document from this record, in the booking's write.
   * True when the record is our own copy: it is linked, never drafted.
   */
  answerSent?: (db: Db) => Promise<boolean>;
  /** Stored on the row: match and link as usual, but never draft. */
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

/** Books a stored row; null when it is not to be settled. */
type BookRow = (inboxItemId: string) => Promise<IngestOutcome | null>;

/** The two writes a stored record can need: the booking, and a re-read of it. */
export interface RowWrites {
  book: BookRow;
  /** Stores a re-read record and follows it; null when nothing is decided. */
  correct: (
    inboxItemId: string,
    record: RefreshRecord,
    manualOnly?: boolean,
  ) => Promise<IngestOutcome | null>;
}

/** Stores one source record, then has it booked; a known `(source, externalRef)` is `duplicate`. */
export async function ingestSourceRecord(
  orgId: string,
  input: SourceRecordInput,
  options: IngestOptions,
  writes: RowWrites,
): Promise<IngestOutcome> {
  const record = sourceRecordSchema.parse(input);
  // A row is never removed, so a record known now is still known in the turn. A
  // damaged one is written over, so its file is stored like a new record's.
  const known = await inOrg({ orgId }, (db) => findExisting(db, orgId, record));
  const file =
    known && !isDamagedRow(known) ? null : await storeFile(orgId, record);

  const stored = await inOrg({ orgId }, async (db) => {
    await takeOrgTurn(db, orgId);
    const existing = await findExisting(db, orgId, record);
    if (existing && !isDamagedRow(existing)) return { existing };
    const inserted = await insertRow(
      db,
      orgId,
      record,
      file,
      options,
      existing?.id,
    );
    if (!inserted) throw new Error("Source record insert failed");
    return { inserted };
  });

  if (stored.existing) {
    const { id, status } = stored.existing;
    if (status === INBOX_ITEM_STATUS.IGNORED) {
      return { kind: "ignored", inboxItemId: id };
    }
    await writes.correct(id, record, options.manualOnly);
    return { kind: "duplicate", inboxItemId: id };
  }
  const { inserted } = stored;
  if (options.ignoreReason) {
    return { kind: "ignored", inboxItemId: inserted.id };
  }
  return (await writes.book(inserted.id)) ?? settledMeanwhile(orgId, inserted);
}

/** What another record's write made of a new row before its own settle. */
async function settledMeanwhile(
  orgId: string,
  { id, kind }: StoredRow,
): Promise<IngestOutcome> {
  const [row] = await inOrg({ orgId }, (db) =>
    db
      .select({
        documentId: inboxItems.documentId,
        status: inboxItems.status,
      })
      .from(inboxItems)
      .where(and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, id))),
  );
  const documentId =
    row?.status === INBOX_ITEM_STATUS.MATCHED ? row.documentId : null;
  if (!documentId) return { kind: "duplicate", inboxItemId: id };
  const linked = { kind: "linked", inboxItemId: id } as const;
  if (kind === "invoice") return { ...linked, invoiceId: documentId };
  if (kind === "credit_note") return { ...linked, creditNoteId: documentId };
  return { ...linked, expenseId: documentId };
}
