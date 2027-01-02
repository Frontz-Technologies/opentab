// Dispatches one invoice record: policy types it, documents stores and links
// it, the builder drafts the expense. A throw fails this record; the caller
// counts it.

import { and, eq, ne, sql } from "drizzle-orm";
import { ZodError } from "zod";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documents,
  inboxItems,
  INBOX_ITEM_SOURCE,
  type InboxItem,
  type InboxItemSource,
} from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";
import {
  flagCancelled,
  ingestSourceRecord,
  noteBuildFailure,
  OrgLockTimeoutError,
  type RowWrites,
  type IngestOptions,
  type IngestOutcome,
  isDamagedRow,
} from "@/lib/inbox";
import type { SyncCounts } from "./counts";
import {
  buildableCreditTypes,
  documentPolicy,
  IGNORE_REASON,
  purchaseVatRule,
  type PolicyResult,
} from "./document-policy";
import { createsAction, dryRunRecord, tally } from "./record-tally";
import { confirmSentCopy, raiseStatedDiffers } from "./confirm-sent-copy";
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
): Promise<void> {
  const out = await records.cancel(inboxItemId, mark);
  if (out.kind === "busy") throw new OrgLockTimeoutError();
}

export const writesWith = (records: SourceRecords): RowWrites => ({
  book: async (id) => outcomeOf(await records.book(id)),
  correct: async (id, record, manualOnly) =>
    outcomeOf(await records.correct(id, record, manualOnly)),
});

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
export const mydataReader: {
  sources: readonly InboxItemSource[];
  read: (row: InboxItem) => IngestOptions;
} = {
  sources: [
    INBOX_ITEM_SOURCE.MYDATA_RECEIVED,
    INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED,
  ],
  read: settleOptionsOfRow,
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
        cancelledByMark: sql<
          string | null
        >`${inboxItems.rawPayloadJson} ->> 'cancelledByMark'`,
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

/** The card for a record that contradicts our sent copy, or cancels one that is not void. */
async function raiseSentCard(
  orgId: string,
  sent: Awaited<ReturnType<typeof confirmSentCopy>>,
  inboxItemId: string,
): Promise<void> {
  const cancelled = sent.kind === "cancelled" && !sent.voided;
  if (sent.kind !== "differs" && !cancelled) return;
  await inOrg({ orgId }, async (db) => {
    if (sent.kind === "differs") {
      await raiseStatedDiffers(db, orgId, inboxItemId, sent.documentId);
    } else {
      await flagCancelled(db, orgId, {
        inboxItemId,
        documentId: sent.documentId,
      });
    }
  });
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
  sent: Awaited<ReturnType<typeof confirmSentCopy>>,
): Promise<void> {
  const { orgId, direction, counts } = ctx;
  const settled = await writesWith(ctx.records).correct(
    known.id,
    { ...toSourceRecord(invoice, direction), kind: policy.kind },
    manualOnly,
  );
  if (settled) tally(counts, settled, null, policy.kind === "credit_note");
  else counts.skipped++;
  // After the booking, which stops at an open card; before the cancellation,
  // whose card would not name our document.
  await raiseSentCard(orgId, sent, known.id);
  // An ignored row is not refreshed, and keeps a cancellation all the same.
  if (invoice.cancelledByMark) {
    await cancelRecord(ctx.records, known.id, invoice.cancelledByMark);
  }
}

/** Our own sent copy that this record confirms, contradicts or cancels. */
async function sentCopyOf(
  ctx: RecordContext,
  policy: PolicyResult,
  invoice: ParsedInvoice,
): Promise<Awaited<ReturnType<typeof confirmSentCopy>>> {
  const saleKind = policy.action === "credit" ? "credit_note" : "invoice";
  const money = policy.action === "invoice" || policy.action === "credit";
  return ctx.direction === "transmitted" && money
    ? inOrg({ orgId: ctx.orgId }, (db) =>
        confirmSentCopy(db, ctx.orgId, invoice, saleKind),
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
    : await ignoreReasonFor(ctx, invoice, policy);
  const outcome = await ingestSourceRecord(
    orgId,
    { ...toSourceRecord(invoice, direction), kind: policy.kind },
    {
      ...(ignoreReason ? { ignoreReason } : {}),
      ...intake,
    },
    writesWith(ctx.records),
  );
  await raiseSentCard(orgId, sent, outcome.inboxItemId);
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
): Promise<void> {
  const source = sourceForDirection(ctx.direction);
  const row = await findSourceRow(ctx.orgId, source, event.invoiceMark);
  if (!row || ctx.dryRun) {
    ctx.counts.skipped++;
    return;
  }
  await cancelRecord(ctx.records, row.id, event.cancellationMark);
  if (!row.documentId) ctx.counts.skipped++;
}
