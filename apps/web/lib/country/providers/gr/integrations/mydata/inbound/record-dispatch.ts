// Dispatches one invoice record: policy types it, documents stores and links
// it, the builder drafts the expense. A throw fails this record; the caller
// counts it.

import { and, eq } from "drizzle-orm";
import { ZodError } from "zod";
import {
  inboxItems,
  INBOX_ITEM_SOURCE,
  type InboxItem,
  type InboxItemSource,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { inOrg } from "@/lib/tenancy";
import {
  ingestSourceRecord,
  noteBuildFailure,
  OrgLockTimeoutError,
  type RowWrites,
  type IngestOptions,
  type IngestOutcome,
  isDamagedRow,
  CANCEL_IN_PAYLOAD,
} from "@/lib/inbox";
import type { MydataCursor } from "./cursor";
import { isExhausted } from "./cursor-advance";
import type { SyncCounts } from "./counts";
import {
  buildableCreditTypes,
  documentPolicy,
  IGNORE_REASON,
  purchaseVatRule,
  type PolicyResult,
} from "./document-policy";
import { createsAction, dryRunRecord, tally } from "./record-tally";
import {
  answerSentCopy,
  answerOnBooking,
  confirmAfter,
  findSentCopy,
  type SentCopy,
} from "./confirm-sent-copy";
import { saleReading } from "./sale-document-input";
import { toSourceRecord, type MydataDirection } from "./mapper";
import { fillMissingVat } from "./fill-vat";
import { BuildError } from "@/lib/inbox/client";
import type { BookOutcome, SourceRecords } from "@opentab/country-kit";
import { payloadAsInvoice, prepareReceived } from "./received-builder";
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

/** A correction that stored nothing: only another read of the record repeats it. */
export class CorrectionFailed extends Error {}

/** A write as the loop reads it: a busy turn and a refusal are thrown. */
function outcomeOf(out: BookOutcome): IngestOutcome | null {
  if (out.kind === "busy") throw new OrgLockTimeoutError();
  if (out.kind === "refused") throw new BuildError(out.code);
  return out.kind === "unchanged" || out.kind === "updated" ? null : out;
}

/** Applies a record's cancellation; a busy turn is thrown. */
export async function cancelRecord(
  records: SourceRecords,
  inboxItemId: string,
  mark?: string,
  gaveUp?: boolean,
): Promise<void> {
  const out = await records.cancel(inboxItemId, mark, gaveUp);
  if (out.kind === "busy") throw new OrgLockTimeoutError();
  if (out.kind === "failed") throw new Error("cancellation not applied");
}

export const writesWith = (records: SourceRecords): RowWrites => ({
  book: async (id) => outcomeOf(await records.book(id)),
  correct: async (id, record, manualOnly) => {
    const out = await records.correct(id, record, manualOnly).catch(() => {
      throw new CorrectionFailed();
    });
    if (out.kind === "refused" && out.code === "not_stored") {
      throw new CorrectionFailed();
    }
    return outcomeOf(out);
  },
});

/** What settles a stored myDATA row, read from its stored record. */
function settleOptionsOfRow(row: InboxItem): IngestOptions {
  if (!row.rawPayloadJson) return {};
  const invoice = payloadAsInvoice(row.rawPayloadJson);
  const received = row.source === INBOX_ITEM_SOURCE.MYDATA_RECEIVED;
  const { kind, orgId } = row;
  return {
    ...settleOptionsFor(invoice, received ? "received" : "transmitted"),
    // Only a sale we transmitted can be a copy of our own document.
    ...(!received && (kind === "invoice" || kind === "credit_note")
      ? { answerSent: (db: Db) => answerOnBooking(db, orgId, invoice, kind) }
      : {}),
  };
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

/** A refusal that waits for a person is no failed attempt. */
export const isWaiting = (err: unknown): boolean =>
  err instanceof BuildError &&
  ["period_closed", "supplier_required", "too_many_decimals"].includes(
    err.code,
  );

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
  manualOnly: boolean,
  sent: SentCopy,
): Promise<void> {
  const { direction, counts } = ctx;
  const mark = invoice.cancelledByMark;
  const follow = async (booked: IngestOutcome | null) => {
    // Before the cancellation, whose card would not name our document.
    await confirmAfter(ctx.records, sent, known.id, booked);
    // An ignored row is not refreshed, and keeps a cancellation all the same.
    if (mark) await cancelRecord(ctx.records, known.id, mark);
  };
  let settled: IngestOutcome | null;
  try {
    settled = await writesWith(ctx.records).correct(
      known.id,
      { ...toSourceRecord(invoice, direction), kind: policy.kind },
      manualOnly,
    );
  } catch (e) {
    // A correction that fails, or gives up, does not lose the cancellation.
    if (mark) await follow(null).catch(() => undefined);
    throw e;
  }
  if (settled) tally(counts, settled, null, policy.kind === "credit_note");
  else counts.skipped++;
  await follow(settled);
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
  const intake = {
    // Only money documents of this direction become records. Everything
    // else is stored and left for the user.
    manualOnly:
      policy.action !== creates ||
      sent.kind === "differs" ||
      sent.kind === "cancelled",
  };
  if (known) {
    return dispatchKnown(ctx, invoice, known, policy, intake.manualOnly, sent);
  }

  // Our own document that is already void: the step at the end of the run settles its attempt and links this row; no reconcile, no card.
  const ownVoid = sent.kind === "cancelled" && sent.voided;
  const ignoreReason = ownVoid
    ? IGNORE_REASON.CANCELLED_IN_SOURCE
    : policy.action === "ignore"
      ? (policy.reason ?? null)
      : null;
  const outcome = await ingestSourceRecord(
    orgId,
    { ...toSourceRecord(invoice, direction), kind: policy.kind },
    {
      ...(ignoreReason ? { ignoreReason } : {}),
      ...intake,
    },
    writesWith(ctx.records),
  );
  await confirmAfter(ctx.records, sent, outcome.inboxItemId, outcome);
  tally(
    counts,
    outcome,
    ignoreReason ?? (cancelledNew ? IGNORE_REASON.CANCELLED_IN_SOURCE : null),
    policy.kind === "credit_note",
  );

  const cancellable =
    outcome.kind !== "duplicate" && outcome.kind !== "ignored";
  if (invoice.cancelledByMark && !ownVoid && cancellable) {
    await cancelRecord(ctx.records, outcome.inboxItemId);
  }
}

/** A cancellation event, for the record it names. */
export async function applyCancellation(
  ctx: RecordContext,
  event: { invoiceMark: string; cancellationMark: string },
  cursor: MydataCursor,
): Promise<void> {
  const source = sourceForDirection(ctx.direction);
  const row = await findSourceRow(ctx.orgId, source, event.invoiceMark);
  if (!row || ctx.dryRun) {
    ctx.counts.skipped++;
    return;
  }
  await cancelRecord(
    ctx.records,
    row.id,
    event.cancellationMark,
    isExhausted(cursor, event.invoiceMark),
  );
  if (!row.documentId) ctx.counts.skipped++;
}
