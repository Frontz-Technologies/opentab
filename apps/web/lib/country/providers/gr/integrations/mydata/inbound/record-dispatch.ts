// Handles one invoice record from a page: the document policy decides what it
// is, the documents module stores and links it, and the received builder
// drafts the expense. A throw means this record failed; the caller counts it
// and carries on with the others.

import { and, eq, isNotNull } from "drizzle-orm";
import { ZodError } from "zod";
import {
  countryIntegrationSubmissions,
  CREDIT_NOTE_STATUS,
  creditNotes,
  documentFlags,
  DOCUMENT_FLAG_KIND,
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  INVOICE_STATUS,
  invoices,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  ingestSourceRecord,
  refreshStoredRow,
  type IngestOptions,
  type IngestOutcome,
} from "@/lib/documents";
import { addIgnored, type SyncCounts } from "./counts";
import type { MydataCursor } from "./cursor";
import {
  buildableCreditTypes,
  documentPolicy,
  IGNORE_REASON,
  purchaseVatRule,
  type PolicyResult,
} from "./document-policy";
import { buildExternalCreditNote } from "./credit-builder";
import { buildExternalInvoice } from "./issued-builder";
import { toSourceRecord, type MydataDirection } from "./mapper";
import { fillMissingVat } from "./fill-vat";
import { BuildError, prepareReceived } from "./received-builder";
import { willBeRepaired } from "./repair-filter";
import type { ParsedInvoice } from "./types";

export interface RecordContext {
  orgId: string;
  direction: MydataDirection;
  /** Local filter: documents issued before this date are not stored. */
  startDate: string;
  /** Read and count only; write nothing. */
  dryRun: boolean;
  counts: SyncCounts;
}

export const sourceForDirection = (direction: MydataDirection) =>
  direction === "received"
    ? INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED
    : INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED;

/** A short code for a failed record; never an error message. */
export function failureCode(err: unknown): string {
  if (err instanceof BuildError) return err.code;
  if (err instanceof ZodError) return "invalid_record";
  return "record_failed";
}

export async function findSourceRow(
  orgId: string,
  source: string,
  externalRef: string,
) {
  const [row] = await db
    .select({
      id: inboundDocuments.id,
      status: inboundDocuments.status,
      matchedExpenseId: inboundDocuments.matchedExpenseId,
      matchedInvoiceId: inboundDocuments.matchedInvoiceId,
      matchedCreditNoteId: inboundDocuments.matchedCreditNoteId,
    })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, source),
        eq(inboundDocuments.externalRef, externalRef),
      ),
    );
  return row;
}

/**
 * Raises `cancelled_in_source` on a linked target. A flag of this kind for
 * the same source row, open or already handled by the user, is never raised
 * twice.
 */
export async function flagCancelled(
  orgId: string,
  target: {
    inboundDocumentId: string;
    expenseId?: string;
    invoiceId?: string;
    creditNoteId?: string;
  },
): Promise<void> {
  const [existing] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, target.inboundDocumentId),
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
      inboundDocumentId: target.inboundDocumentId,
      expenseId: target.expenseId ?? null,
      invoiceId: target.invoiceId ?? null,
      creditNoteId: target.creditNoteId ?? null,
    })
    .onConflictDoNothing();
}

/**
 * What a cancellation at the tax authority does to a linked target. An
 * external invoice or credit note is a copy of a document issued elsewhere and is not ours
 * to keep, so it becomes CANCELLED (and drops out of revenue and VAT). Any
 * other target, an invoice issued here, an expense or a credit note, is the user's own
 * record: it is only flagged `cancelled_in_source` and left as it is. Safe to
 * repeat. Nothing is sent to the tax authority.
 */
export async function applyCancelledTarget(
  orgId: string,
  target: {
    inboundDocumentId: string;
    expenseId?: string;
    invoiceId?: string;
    creditNoteId?: string;
  },
): Promise<void> {
  if (target.invoiceId) {
    const [inv] = await db
      .select({ origin: invoices.origin, status: invoices.status })
      .from(invoices)
      .where(and(eq(invoices.id, target.invoiceId), eq(invoices.orgId, orgId)));
    if (inv?.origin === "external") {
      if (inv.status !== INVOICE_STATUS.CANCELLED) {
        await db
          .update(invoices)
          .set({ status: INVOICE_STATUS.CANCELLED, updatedAt: new Date() })
          .where(
            and(
              eq(invoices.id, target.invoiceId),
              eq(invoices.orgId, orgId),
              eq(invoices.origin, "external"),
            ),
          );
      }
      return;
    }
  }
  if (target.creditNoteId) {
    const done = await db
      .update(creditNotes)
      .set({ status: CREDIT_NOTE_STATUS.CANCELLED, updatedAt: new Date() })
      .where(
        and(
          eq(creditNotes.id, target.creditNoteId),
          eq(creditNotes.orgId, orgId),
          eq(creditNotes.origin, "external"),
        ),
      )
      .returning({ id: creditNotes.id });
    if (done.length > 0) return;
  }
  await flagCancelled(orgId, target);
}

/** True when the MARK is a credit note OpenTab itself submitted. */
async function isOwnCreditNote(orgId: string, mark: string): Promise<boolean> {
  const [row] = await db
    .select({ id: countryIntegrationSubmissions.id })
    .from(countryIntegrationSubmissions)
    .where(
      and(
        eq(countryIntegrationSubmissions.orgId, orgId),
        eq(countryIntegrationSubmissions.externalId, mark),
        isNotNull(countryIntegrationSubmissions.creditNoteId),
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

function tally(
  counts: SyncCounts,
  outcome: IngestOutcome,
  reason: string | null,
  credit: boolean,
) {
  switch (outcome.kind) {
    case "created":
    case "created_credit_note":
      if (credit) counts.createdCredit++;
      else counts.created++;
      break;
    case "created_invoice":
      counts.created++;
      break;
    case "linked":
      counts.linked++;
      break;
    case "flagged":
      counts.flagged++;
      break;
    case "unmatched":
      counts.unmatched++;
      break;
    case "ignored":
      if (reason) addIgnored(counts, reason);
      else counts.skipped++;
      break;
    default:
      counts.skipped++;
  }
}

/** The policy action that makes a document of this direction a record. */
const createsAction = (direction: MydataDirection): PolicyResult["action"] =>
  direction === "received" ? "expense" : "invoice";

/** What a run would do, from reads only. */
function dryRunRecord(
  counts: SyncCounts,
  policy: PolicyResult,
  known: boolean,
  cancelled: boolean,
  creates: PolicyResult["action"],
): void {
  if (known) counts.skipped++;
  else if (policy.action === "ignore") {
    addIgnored(counts, policy.reason ?? IGNORE_REASON.TYPE_NOT_USED);
  } else if (policy.action === creates && cancelled) {
    addIgnored(counts, IGNORE_REASON.CANCELLED_IN_SOURCE);
  } else if (policy.action === creates) counts.wouldCreate++;
  else counts.skipped++;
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
 * A MARK that is stored already: refresh it. A row settled again counts like a
 * fresh one; any other known row is skipped. The cancellation is applied after
 * the link, to the new match when there is one; a crash in between would
 * otherwise lose it for good. Applying it twice changes nothing.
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
  if (
    known.matchedExpenseId ||
    known.matchedInvoiceId ||
    known.matchedCreditNoteId
  ) {
    await applyCancelledTarget(orgId, {
      inboundDocumentId: known.id,
      expenseId: known.matchedExpenseId ?? undefined,
      invoiceId: known.matchedInvoiceId ?? undefined,
      creditNoteId: known.matchedCreditNoteId ?? undefined,
    });
  }
}

export async function dispatchInvoice(
  ctx: RecordContext,
  invoice: ParsedInvoice,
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
  const known = await findSourceRow(
    orgId,
    sourceForDirection(direction),
    invoice.mark,
  );
  const creates = creatingAction(direction, policy, header.invoiceType);
  const cancelledNew = policy.action === creates && !!invoice.cancelledByMark;
  if (ctx.dryRun) {
    return dryRunRecord(counts, policy, !!known, cancelledNew, creates);
  }
  // A row that exists is never ingested again. A half-finished one is
  // completed by the repair step at the start of the next run. Its figures are
  // refreshed from this read, so rows stored by an older reader heal; a row
  // whose figures changed is settled again; nothing it links is changed.
  const settleOptions = {
    // Only money documents of this direction become records. Everything
    // else is stored and left for the user.
    manualOnly: policy.action !== creates,
    // A document cancelled before it was first seen is usually reissued:
    // creating it would count the money twice. A match is still linked.
    ...(cancelledNew
      ? { ignoreIfUnmatched: IGNORE_REASON.CANCELLED_IN_SOURCE }
      : {}),
    afterLink: fillMissingVat,
    prepare: (row: InboundDocument) => prepareReceived(orgId, row, invoice),
    buildInvoice: (row: InboundDocument) =>
      buildExternalInvoice(orgId, row, invoice),
    buildCreditNote: (row: InboundDocument) =>
      buildExternalCreditNote(orgId, row, invoice),
  };
  if (known) {
    return dispatchKnown(ctx, invoice, known, policy, settleOptions);
  }

  const ignoreReason = await ignoreReasonFor(ctx, invoice, policy);
  const outcome = await ingestSourceRecord(
    orgId,
    { ...toSourceRecord(invoice, direction), kind: policy.kind },
    {
      ...(ignoreReason ? { ignoreReason } : {}),
      ...settleOptions,
    },
  );
  tally(
    counts,
    outcome,
    ignoreReason ?? (cancelledNew ? IGNORE_REASON.CANCELLED_IN_SOURCE : null),
    policy.kind === "credit_note",
  );

  if (invoice.cancelledByMark && hasCancellableTarget(outcome)) {
    await applyCancelledTarget(orgId, outcome);
  }
}

/**
 * A cancellation event. A linked target is handled by `applyCancelledTarget`
 * (an external invoice or credit note is cancelled, anything else is
 * flagged). A stored row
 * with no target yet remembers the cancellation in its payload, so the repair
 * step applies it once it creates or links the target (a row it then ignores
 * gets no flag). A document not stored yet carries its own `cancelledByMark`
 * when it arrives.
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
  if (row.matchedExpenseId || row.matchedInvoiceId || row.matchedCreditNoteId) {
    await applyCancelledTarget(orgId, {
      inboundDocumentId: row.id,
      expenseId: row.matchedExpenseId ?? undefined,
      invoiceId: row.matchedInvoiceId ?? undefined,
      creditNoteId: row.matchedCreditNoteId ?? undefined,
    });
    return;
  }
  if (row.status === INBOUND_DOCUMENT_STATUS.UNMATCHED) {
    const [current] = await db
      .select({ payload: inboundDocuments.rawPayloadJson })
      .from(inboundDocuments)
      .where(
        and(eq(inboundDocuments.id, row.id), eq(inboundDocuments.orgId, orgId)),
      );
    const payload = current?.payload;
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      await db
        .update(inboundDocuments)
        .set({
          rawPayloadJson: {
            ...payload,
            cancelledByMark: event.cancellationMark,
          },
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(inboundDocuments.id, row.id),
            eq(inboundDocuments.orgId, orgId),
          ),
        );
    }
    // The repair step applies it when it builds the expense or invoice (or
    // ignores the row, with no flag). A row it will never pick up (not a
    // money record by type, a person already has a flag for it, or it gave
    // up after five tries) is flagged now, on the source row alone.
    if (
      current &&
      !(await willBeRepaired(orgId, ctx.direction, cursor, row.id))
    ) {
      await flagCancelled(orgId, { inboundDocumentId: row.id });
    }
  }
  counts.skipped++;
}
