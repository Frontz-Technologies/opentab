// Dispatches one invoice record: policy types it, documents stores and links
// it, the builder drafts the expense. A throw fails this record; the caller
// counts it.

import { and, eq, ne } from "drizzle-orm";
import { ZodError } from "zod";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documentFlags,
  documents,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  inboxItems,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
  type InboxItem,
  type InboxItemSource,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { inOrg } from "@/lib/tenancy";
import {
  ingestSourceRecord,
  noteBuildFailure,
  OrgLockTimeoutError,
  refreshStoredRow,
  type BookRow,
  type IngestOptions,
  type IngestOutcome,
  isDamagedRow,
} from "@/lib/inbox";
import type { SyncCounts } from "./counts";
import type { MydataCursor } from "./cursor";
import {
  buildableCreditTypes,
  documentPolicy,
  IGNORE_REASON,
  purchaseVatRule,
  type PolicyResult,
} from "./document-policy";
import { createsAction, dryRunRecord, tally } from "./record-tally";
import {
  CANCEL_IN_PAYLOAD,
  cancelSaleDocument,
  closeWaiting,
  decidingCard,
  keepWaiting,
  storeCancellation,
} from "./cancel-sale-document";
import {
  answerSentCopy,
  findSentCopy,
  type SentCopy,
} from "./confirm-sent-copy";
import { saleReading } from "./sale-document-input";
import { toSourceRecord, type MydataDirection } from "./mapper";
import { fillMissingVat } from "./fill-vat";
import { BuildError } from "@/lib/inbox/client";
import type { SourceRecords } from "@opentab/country-kit";
import { payloadAsInvoice, prepareReceived } from "./received-builder";
import { willBeRepaired } from "./repair-filter";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";

export interface RecordContext {
  orgId: string;
  direction: MydataDirection;
  /** Local filter: documents issued before this date are not stored. */
  startDate: string;
  /** Read and count only; write nothing. */
  dryRun: boolean;
  counts: SyncCounts;
  records: SourceRecords;
}

/** Booking as the loop reads it: a busy turn and a refusal are thrown. */
export const bookWith =
  (records: SourceRecords): BookRow =>
  async (inboxItemId) => {
    const out = await records.book(inboxItemId);
    if (out.kind === "busy") throw new OrgLockTimeoutError();
    if (out.kind === "refused") throw new BuildError(out.code);
    return out.kind === "unchanged" ? null : out;
  };

/** What settles a stored myDATA row, read from its stored record. */
function settleOptionsOfRow(row: InboxItem): IngestOptions {
  if (!row.rawPayloadJson) return {};
  return settleOptionsFor(
    payloadAsInvoice(row.rawPayloadJson),
    row.source === INBOX_ITEM_SOURCE.MYDATA_RECEIVED
      ? "received"
      : "transmitted",
  );
}

/** The myDATA rows and how each is read. */
export const mydataReader = {
  sources: [
    INBOX_ITEM_SOURCE.MYDATA_RECEIVED,
    INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED,
  ] as readonly InboxItemSource[],
  read: settleOptionsOfRow,
  answerSentCopy: (db: Db, orgId: string, row: InboxItem, documentId: string) =>
    answerSentCopy(db, orgId, payloadAsInvoice(row.rawPayloadJson), documentId),
  /** The documents a stored credit says it lowers. */
  creditedReferences: (row: InboxItem): string[] =>
    payloadAsInvoice(row.rawPayloadJson).invoiceHeader.correlatedInvoices ?? [],
};

/** What settles a stored row. @public Exported for its tests. */
export function settleOptionsFor(
  invoice: ParsedInvoice,
  direction: MydataDirection,
): Pick<
  IngestOptions,
  "afterLink" | "prepare" | "readSale" | "ignoreIfUnmatched"
> {
  return {
    // A document cancelled before it was first seen is usually reissued:
    // creating it would count the money twice. A match is still linked.
    ...(isCancelledNew(invoice, direction)
      ? { ignoreIfUnmatched: IGNORE_REASON.CANCELLED_IN_SOURCE }
      : {}),
    afterLink: fillMissingVat,
    prepare: (row: InboxItem) => prepareReceived(row, invoice),
    readSale: (row: InboxItem) =>
      saleReading(
        row,
        invoice,
        row.kind === "credit_note" ? "credit_note" : "invoice",
      ),
  };
}

/** A cancelled record of a type that would become a bill or invoice. */
function isCancelledNew(invoice: ParsedInvoice, direction: MydataDirection) {
  const type = invoice.invoiceHeader.invoiceType;
  const policy = documentPolicy(
    type,
    direction === "received" ? "received" : "issued",
  );
  return (
    !!invoice.cancelledByMark &&
    policy.action === creatingAction(direction, policy, type)
  );
}

export const sourceForDirection = (direction: MydataDirection) =>
  direction === "received"
    ? INBOX_ITEM_SOURCE.MYDATA_RECEIVED
    : INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED;

/** A short code for a failed record; never an error message. */
export function failureCode(err: unknown): string {
  if (err instanceof BuildError) return err.code;
  if (err instanceof ZodError) return "invalid_record";
  return "record_failed";
}

/** Keeps the code of a failed build on the row it came from. */
export const noteSourceFailure = (
  orgId: string,
  source: InboxItemSource,
  mark: string,
  err: unknown,
) =>
  // Never throws, the scope included: the first error matters more.
  inOrg({ orgId }, (db) =>
    noteBuildFailure(db, orgId, source, mark, err),
  ).catch(() => undefined);

/** A refusal that waits for a person to act elsewhere (a closed period) is no failed attempt. */
export const isWaiting = (err: unknown): boolean =>
  err instanceof BuildError && err.code === "period_closed";

export async function findSourceRow(
  orgId: string,
  source: InboxItemSource,
  externalRef: string,
) {
  const [row] = await inOrg({ orgId }, (db) =>
    db
      .select({
        id: inboxItems.id,
        status: inboxItems.status,
        documentId: inboxItems.documentId,
        reviewReason: inboxItems.reviewReason,
        cancelledByMark: CANCEL_IN_PAYLOAD,
      })
      .from(inboxItems)
      .where(
        and(
          eq(inboxItems.orgId, orgId),
          eq(inboxItems.source, source),
          eq(inboxItems.externalRef, externalRef),
        ),
      ),
  );
  return row;
}

/**
 * Raises `cancelled_in_source`, once per source row, open or handled. A card
 * that waited becomes one a person decides. False when nothing was written.
 */
export async function flagCancelled(
  db: Db,
  orgId: string,
  target: { inboxItemId: string; documentId?: string },
): Promise<boolean> {
  const [existing] = await db
    .select({ id: documentFlags.id, detail: documentFlags.detailJson })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, target.inboxItemId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE),
      ),
    )
    .limit(1);
  if (existing) {
    if (!(existing.detail as { waiting?: string } | null)?.waiting)
      return false;
    await db
      .update(documentFlags)
      .set({
        status: DOCUMENT_FLAG_STATUS.OPEN,
        detailJson: null,
        updatedAt: new Date(),
      })
      .where(
        and(eq(documentFlags.id, existing.id), eq(documentFlags.orgId, orgId)),
      );
    return true;
  }
  const added = await db
    .insert(documentFlags)
    .values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE,
      inboxItemId: target.inboxItemId,
      documentId: target.documentId ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: documentFlags.id });
  return added.length > 0;
}

/**
 * A sale issued elsewhere is voided, so it drops out of revenue and VAT. Any
 * other target is the user's own record: flagged `cancelled_in_source`. Safe to
 * repeat. Nothing is sent to the tax authority.
 */
export async function applyCancelledTarget(
  orgId: string,
  target: {
    inboxItemId: string;
    /** A bill, as ingest names it. */
    expenseId?: string;
    /** A new or linked sale: ingest names its document by kind. */
    invoiceId?: string;
    creditNoteId?: string;
    /** A sale or bill: a sale issued elsewhere is voided, anything else gets a card. */
    documentId?: string;
  },
): Promise<void> {
  await inOrg({ orgId }, (db) => applyInScope(db, orgId, target));
}

async function applyInScope(
  db: Db,
  orgId: string,
  target: Parameters<typeof applyCancelledTarget>[1],
): Promise<void> {
  const { inboxItemId } = target;
  // A card a person decides, open or answered, is left to them.
  const [decided] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, inboxItemId),
        decidingCard(),
      ),
    )
    .limit(1);
  if (decided) return;
  const documentId =
    target.documentId ??
    target.invoiceId ??
    target.creditNoteId ??
    target.expenseId;
  if (documentId) {
    const outcome = await db.transaction((tx) =>
      cancelSaleDocument(tx, orgId, documentId),
    );
    if (outcome === "waiting") {
      return keepWaiting(db, orgId, inboxItemId, documentId);
    }
    if (outcome === "voided" || outcome === "already") {
      await closeWaiting(db, orgId, inboxItemId);
    }
    if (outcome === "person" || outcome === "gone") {
      await flagCancelled(db, orgId, { inboxItemId, documentId });
    }
    return;
  }
  await flagCancelled(db, orgId, { inboxItemId });
}

/** Writes what the record says of our sent copy; a busy turn holds the page. */
async function confirmSent(
  ctx: RecordContext,
  inboxItemId: string,
  documentId: string,
): Promise<void> {
  const out = await ctx.records.confirmSent(inboxItemId, documentId);
  if (out.kind === "busy") throw new OrgLockTimeoutError();
}

/** Booking, after the sent copy it confirms: else it would draft our own document again. */
function bookSent(ctx: RecordContext, sent: SentCopy): BookRow {
  const book = bookWith(ctx.records);
  if (sent.kind !== "confirmed") return book;
  return async (inboxItemId) => {
    await confirmSent(ctx, inboxItemId, sent.documentId);
    return book(inboxItemId);
  };
}

/** After the booking, which stops at an open card. A void copy waits for the end of the run. */
async function confirmAfter(
  ctx: RecordContext,
  sent: SentCopy,
  inboxItemId: string,
): Promise<void> {
  if (sent.kind === "none" || (sent.kind === "cancelled" && sent.voided))
    return;
  await confirmSent(ctx, inboxItemId, sent.documentId);
}

/**
 * True when the MARK is a credit note OpenTab itself submitted; a MARK a
 * person stated is no proof.
 *
 * @public Exported for its test.
 */
export async function isOwnCreditNote(
  orgId: string,
  mark: string,
): Promise<boolean> {
  const [row] = await inOrg({ orgId }, (db) =>
    db
      .select({ id: countryIntegrationSubmissions.id })
      .from(countryIntegrationSubmissions)
      .innerJoin(
        documents,
        and(
          eq(documents.orgId, countryIntegrationSubmissions.orgId),
          eq(documents.id, countryIntegrationSubmissions.documentId),
        ),
      )
      .where(
        and(
          eq(countryIntegrationSubmissions.orgId, orgId),
          eq(countryIntegrationSubmissions.externalId, mark),
          ne(countryIntegrationSubmissions.status, STATUS.STATED),
          eq(documents.kind, "credit_note"),
        ),
      )
      .limit(1),
  );
  return !!row;
}

async function ignoreReasonFor(
  ctx: RecordContext,
  invoice: ParsedInvoice,
  policy: PolicyResult,
): Promise<string | null> {
  if (policy.action === "ignore") return policy.reason ?? null;
  if (
    policy.action === "credit" &&
    ctx.direction === "transmitted" &&
    (await isOwnCreditNote(ctx.orgId, invoice.mark))
  ) {
    return IGNORE_REASON.ISSUED_HERE;
  }
  return null;
}

/** An outcome that names a source row (and maybe a target) to cancel. */
export function hasCancellableTarget(
  outcome: IngestOutcome,
): outcome is Exclude<IngestOutcome, { kind: "duplicate" | "ignored" }> {
  return outcome.kind !== "duplicate" && outcome.kind !== "ignored";
}

/** The policy action that becomes a record: the direction's, `credit` for a credit note type OpenTab builds (5.1, 5.2, 11.4; also 13.31 and 14.31 when transmitted), or `expense` for a transmitted purchase. */
function creatingAction(
  direction: MydataDirection,
  policy: PolicyResult,
  invoiceType: string,
): PolicyResult["action"] {
  if (direction === "transmitted" && purchaseVatRule(invoiceType)) {
    return policy.action;
  }
  const buildsCredit =
    policy.action === "credit" && buildableCreditTypes().includes(invoiceType);
  return buildsCredit ? "credit" : createsAction(direction);
}

/**
 * A stored MARK: refresh it. Re-settled rows count as fresh; others skipped.
 * Apply the cancellation after the link, to the new match; a crash in between
 * would lose it. Applying it twice changes nothing.
 */
async function dispatchKnown(
  ctx: RecordContext,
  invoice: ParsedInvoice,
  known: NonNullable<Awaited<ReturnType<typeof findSourceRow>>>,
  policy: PolicyResult,
  options: IngestOptions,
  sent: SentCopy,
): Promise<void> {
  const { orgId, direction, counts } = ctx;
  // An ignored row is not refreshed, and keeps a cancellation all the same.
  if (invoice.cancelledByMark) {
    const mark = invoice.cancelledByMark;
    await inOrg({ orgId }, (db) =>
      storeCancellation(db, orgId, known.id, mark),
    );
  }
  const settled = await refreshStoredRow(
    orgId,
    known.id,
    { ...toSourceRecord(invoice, direction), kind: policy.kind },
    bookSent(ctx, sent),
    options,
  );
  if (settled) tally(counts, settled, null, policy.kind === "credit_note");
  else counts.skipped++;
  // Before the cancellation, whose card would not name our document.
  await confirmAfter(ctx, sent, known.id);
  if (!invoice.cancelledByMark) return;
  if (settled) {
    if (hasCancellableTarget(settled))
      await applyCancelledTarget(orgId, settled);
    return;
  }
  if (known.documentId) {
    await applyCancelledTarget(orgId, {
      inboxItemId: known.id,
      documentId: known.documentId,
    });
  }
}

/** Our own sent copy that this record confirms, contradicts or cancels. */
async function sentCopyOf(
  ctx: RecordContext,
  policy: PolicyResult,
  invoice: ParsedInvoice,
): Promise<SentCopy> {
  const saleKind = policy.action === "credit" ? "credit_note" : "invoice";
  const money = policy.action === "invoice" || policy.action === "credit";
  return ctx.direction === "transmitted" && money
    ? inOrg({ orgId: ctx.orgId }, (db) =>
        findSentCopy(db, ctx.orgId, invoice, saleKind),
      )
    : { kind: "none" };
}

/** The read with the cancellation its row already holds, and the row it is known by. */
async function storedRecordOf(ctx: RecordContext, read: ParsedInvoice) {
  const source = sourceForDirection(ctx.direction);
  const row = await findSourceRow(ctx.orgId, source, read.mark);
  return {
    invoice: row?.cancelledByMark
      ? {
          ...read,
          cancelledByMark: read.cancelledByMark ?? row.cancelledByMark,
        }
      : read,
    // A damaged row holds nothing of its document: it is written over.
    known: row && !isDamagedRow(row) ? row : undefined,
  };
}

export async function dispatchInvoice(
  ctx: RecordContext,
  read: ParsedInvoice,
): Promise<void> {
  const { orgId, direction, counts } = ctx;
  const { invoice, known } = await storedRecordOf(ctx, read);
  const header = invoice.invoiceHeader;
  if (header.issueDate < ctx.startDate) {
    counts.beforeStart++;
    return;
  }
  const policy = documentPolicy(
    header.invoiceType,
    direction === "received" ? "received" : "issued",
  );
  const creates = creatingAction(direction, policy, header.invoiceType);
  const cancelledNew = isCancelledNew(invoice, direction);
  if (ctx.dryRun) {
    return dryRunRecord(counts, policy, !!known, cancelledNew, creates);
  }
  const sent = await sentCopyOf(ctx, policy, invoice);
  // An existing row is not ingested again (repair finishes a half-written one): its figures
  // refresh from this read and changed ones resettle; nothing it links is changed.
  const intake: IngestOptions = {
    // Only money documents of this direction become records. Everything
    // else is stored and left for the user.
    manualOnly:
      policy.action !== creates ||
      sent.kind === "differs" ||
      sent.kind === "cancelled",
  };
  if (known) {
    const options = { ...intake, afterLink: fillMissingVat };
    return dispatchKnown(ctx, invoice, known, policy, options, sent);
  }

  // Our own document that is already void: the step at the end of the run settles its attempt and links this row; no reconcile, no card.
  const ownVoid = sent.kind === "cancelled" && sent.voided;
  const ignoreReason = ownVoid
    ? IGNORE_REASON.CANCELLED_IN_SOURCE
    : await ignoreReasonFor(ctx, invoice, policy);
  const outcome = await ingestSourceRecord(
    orgId,
    { ...toSourceRecord(invoice, direction), kind: policy.kind },
    {
      ...(ignoreReason ? { ignoreReason } : {}),
      ...intake,
    },
    bookSent(ctx, sent),
  );
  await confirmAfter(ctx, sent, outcome.inboxItemId);
  tally(
    counts,
    outcome,
    ignoreReason ?? (cancelledNew ? IGNORE_REASON.CANCELLED_IN_SOURCE : null),
    policy.kind === "credit_note",
  );

  if (invoice.cancelledByMark && !ownVoid && hasCancellableTarget(outcome)) {
    await applyCancelledTarget(orgId, outcome);
  }
}

/**
 * A cancellation event: kept on the row, then applied, or flagged when repair
 * will not book the row. An unstored document carries its own mark on arrival.
 */
export async function applyCancellation(
  ctx: RecordContext,
  event: { invoiceMark: string; cancellationMark: string },
  cursor: MydataCursor,
): Promise<void> {
  const { orgId, counts } = ctx;
  const source = sourceForDirection(ctx.direction);
  const row = await findSourceRow(orgId, source, event.invoiceMark);
  if (!row || ctx.dryRun) {
    counts.skipped++;
    return;
  }
  await inOrg({ orgId }, (db) =>
    storeCancellation(db, orgId, row.id, event.cancellationMark),
  );
  if (row.documentId) {
    await applyCancelledTarget(orgId, {
      inboxItemId: row.id,
      documentId: row.documentId,
    });
    return;
  }
  // Repair applies it when it builds the target, or ignores the row with no
  // flag. A row repair will never pick up (not a money type, already flagged,
  // gave up) is flagged now, on the source row alone.
  if (
    row.status === INBOX_ITEM_STATUS.UNMATCHED &&
    !(await inOrg({ orgId }, (db) =>
      willBeRepaired(db, orgId, ctx.direction, cursor, row.id),
    ))
  ) {
    await inOrg({ orgId }, (db) =>
      flagCancelled(db, orgId, { inboxItemId: row.id }),
    );
  }
  counts.skipped++;
}
