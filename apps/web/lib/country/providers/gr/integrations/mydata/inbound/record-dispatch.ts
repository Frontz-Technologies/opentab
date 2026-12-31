// Dispatches one invoice record: policy types it, documents stores and links
// it, the builder drafts the expense. A throw fails this record; the caller
// counts it.

import { and, asc, eq, isNull, ne, notExists, or, sql } from "drizzle-orm";
import { ZodError } from "zod";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  documentFlags,
  documents,
  DOCUMENT_FLAG_KIND,
  inboxItems,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
  type InboxItem,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import {
  dropDamagedRecord,
  ingestSourceRecord,
  refreshStoredRow,
  SOURCE_REVIEW_REASON,
  withOrgLock,
  type IngestOptions,
  type IngestOutcome,
} from "@/lib/inbox";
import { addIgnored, type SyncCounts } from "./counts";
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
  cancelSaleDocument,
  closeWaiting,
  keepWaiting,
} from "./cancel-sale-document";
import { confirmSentCopy, raiseStatedDiffers } from "./confirm-sent-copy";
import { buildSaleDocument } from "./sale-document-builder";
import { toSourceRecord, type MydataDirection } from "./mapper";
import { fillMissingVat } from "./fill-vat";
import { noteBuildFailure } from "./build-failure";
import { BuildError, prepareReceived } from "./received-builder";
import { willBeRepaired } from "./repair-filter";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";

const log = createLogger("mydata-record-dispatch");

export interface RecordContext {
  orgId: string;
  direction: MydataDirection;
  /** Local filter: documents issued before this date are not stored. */
  startDate: string;
  /** Read and count only; write nothing. */
  dryRun: boolean;
  counts: SyncCounts;
}

/** What settles a stored row: one place for the live sync and the repair. */
export function settleOptionsFor(
  orgId: string,
  invoice: ParsedInvoice,
): Pick<
  IngestOptions,
  "afterLink" | "prepare" | "buildInvoice" | "buildCreditNote"
> {
  return {
    afterLink: fillMissingVat,
    prepare: (row: InboxItem) => prepareReceived(orgId, row, invoice),
    buildInvoice: async (row: InboxItem) => ({
      invoiceId: (await buildSaleDocument(db, orgId, row, invoice, "invoice"))
        .documentId,
    }),
    buildCreditNote: async (row: InboxItem) => ({
      creditNoteId: (
        await buildSaleDocument(db, orgId, row, invoice, "credit_note")
      ).documentId,
    }),
  };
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
  source: string,
  mark: string,
  err: unknown,
) => noteBuildFailure(db, orgId, source, mark, err);

/** A refusal that waits for a person to act elsewhere (a closed period) is no failed attempt. */
export const isWaiting = (err: unknown): boolean =>
  err instanceof BuildError && err.code === "period_closed";

export async function findSourceRow(
  orgId: string,
  source: string,
  externalRef: string,
) {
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
        eq(inboxItems.source, source),
        eq(inboxItems.externalRef, externalRef),
      ),
    );
  return row;
}

/**
 * Raises `cancelled_in_source` on a linked target. Never raised twice for the
 * same source row, open or handled.
 */
export async function flagCancelled(
  orgId: string,
  target: { inboxItemId: string; documentId?: string },
): Promise<void> {
  const [existing] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, target.inboxItemId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE),
      ),
    )
    .limit(1);
  if (existing) return;
  await db
    .insert(documentFlags)
    .values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE,
      inboxItemId: target.inboxItemId,
      documentId: target.documentId ?? null,
    })
    .onConflictDoNothing();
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
  const { inboxItemId } = target;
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
      return flagCancelled(orgId, { inboxItemId, documentId });
    }
    return;
  }
  await flagCancelled(orgId, { inboxItemId });
}

/** The card for a record that contradicts our sent copy, or cancels one that is not void. */
async function raiseSentCard(
  orgId: string,
  sent: Awaited<ReturnType<typeof confirmSentCopy>>,
  inboxItemId: string,
): Promise<void> {
  if (sent.kind === "differs") {
    await raiseStatedDiffers(db, orgId, inboxItemId, sent.documentId);
  } else if (sent.kind === "cancelled" && !sent.voided) {
    await flagCancelled(orgId, {
      inboxItemId,
      documentId: sent.documentId,
    });
  }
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
  const [row] = await db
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
    .limit(1);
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
function hasCancellableTarget(
  outcome: IngestOutcome,
): outcome is Exclude<IngestOutcome, { kind: "duplicate" | "ignored" }> {
  return outcome.kind !== "duplicate" && outcome.kind !== "ignored";
}

/** The policy action that becomes a record: the direction's, `credit` for a credit note type OpenTab builds (5.1, 5.2, 11.4; also 13.31 and 14.31 when transmitted), or `expense` for a transmitted purchase. */
export function creatingAction(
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
  settleOptions: IngestOptions,
): Promise<void> {
  const { orgId, direction, counts } = ctx;
  const settled = await refreshStoredRow(
    orgId,
    known.id,
    toSourceRecord(invoice, direction),
    settleOptions,
  );
  if (settled) tally(counts, settled, null, policy.kind === "credit_note");
  else counts.skipped++;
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
): Promise<Awaited<ReturnType<typeof confirmSentCopy>>> {
  const saleKind = policy.action === "credit" ? "credit_note" : "invoice";
  const money = policy.action === "invoice" || policy.action === "credit";
  return ctx.direction === "transmitted" && money
    ? confirmSentCopy(db, ctx.orgId, invoice, saleKind)
    : { kind: "none" };
}

/** The id of a row that waits with nothing of its document read, or null. */
function damagedRowOf(
  known: Awaited<ReturnType<typeof findSourceRow>>,
): string | null {
  const damaged =
    known?.reviewReason === SOURCE_REVIEW_REASON.INVALID_SOURCE &&
    known.status === INBOX_ITEM_STATUS.UNMATCHED;
  return damaged ? known.id : null;
}

/** This read stands for the damaged one: stored as new, in one turn. */
function replaceDamaged(
  ctx: RecordContext,
  invoice: ParsedInvoice,
  rowId: string,
): Promise<void> {
  return withOrgLock(ctx.orgId, async () => {
    await dropDamagedRecord(ctx.orgId, rowId);
    await dispatchInvoice(ctx, invoice);
  });
}

export async function dispatchInvoice(
  ctx: RecordContext,
  invoice: ParsedInvoice,
): Promise<void> {
  const known = await findSourceRow(
    ctx.orgId,
    sourceForDirection(ctx.direction),
    invoice.mark,
  );
  const damaged = damagedRowOf(known);
  return damaged && !ctx.dryRun
    ? replaceDamaged(ctx, invoice, damaged)
    : dispatchRead(ctx, invoice, known);
}

async function dispatchRead(
  ctx: RecordContext,
  invoice: ParsedInvoice,
  known: Awaited<ReturnType<typeof findSourceRow>>,
): Promise<void> {
  const { orgId, direction, counts } = ctx;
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
  const cancelledNew = policy.action === creates && !!invoice.cancelledByMark;
  if (ctx.dryRun) {
    // A damaged row holds nothing: this record would be stored.
    const seen = !!known && !damagedRowOf(known);
    return dryRunRecord(counts, policy, seen, cancelledNew, creates);
  }
  const sent = await sentCopyOf(ctx, policy, invoice);
  // An existing row is never ingested; repair finishes a half-written one.
  // Figures refresh from this read; older rows heal, changed figures resettle.
  // Nothing it links is changed.
  const settleOptions = {
    // Only money documents of this direction become records. Everything
    // else is stored and left for the user.
    manualOnly:
      policy.action !== creates ||
      sent.kind === "differs" ||
      sent.kind === "cancelled",
    // A document cancelled before it was first seen is usually reissued:
    // creating it would count the money twice. A match is still linked.
    ...(cancelledNew
      ? { ignoreIfUnmatched: IGNORE_REASON.CANCELLED_IN_SOURCE }
      : {}),
    ...settleOptionsFor(orgId, invoice),
  };
  if (known) {
    await raiseSentCard(orgId, sent, known.id);
    return dispatchKnown(ctx, invoice, known, policy, settleOptions);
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
      ...settleOptions,
    },
  );
  await raiseSentCard(orgId, sent, outcome.inboxItemId);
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
 * A cancellation event. A linked target goes to `applyCancelledTarget`. A
 * stored row with no target keeps it in its payload; repair applies it. A
 * document not stored yet carries its own `cancelledByMark` on arrival.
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
  if (row.documentId) {
    await applyCancelledTarget(orgId, {
      inboxItemId: row.id,
      documentId: row.documentId,
    });
    return;
  }
  if (row.status === INBOX_ITEM_STATUS.UNMATCHED) {
    const [current] = await db
      .select({ payload: inboxItems.rawPayloadJson })
      .from(inboxItems)
      .where(and(eq(inboxItems.id, row.id), eq(inboxItems.orgId, orgId)));
    const payload = current?.payload;
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      await db
        .update(inboxItems)
        .set({
          rawPayloadJson: {
            ...payload,
            cancelledByMark: event.cancellationMark,
          },
          updatedAt: new Date(),
        })
        .where(and(eq(inboxItems.id, row.id), eq(inboxItems.orgId, orgId)));
    }
    // Repair applies it when it builds the target, or ignores the row with no
    // flag. A row repair will never pick up (not a money type, already flagged,
    // gave up) is flagged now, on the source row alone.
    if (
      current &&
      !(await willBeRepaired(orgId, ctx.direction, cursor, row.id))
    ) {
      await flagCancelled(orgId, { inboxItemId: row.id });
    }
  }
  counts.skipped++;
}
