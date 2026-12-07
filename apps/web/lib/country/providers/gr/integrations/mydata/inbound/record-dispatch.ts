// Handles one invoice record from a page: the document policy decides what it
// is, the documents module stores and links it, and the received builder
// drafts the expense. A throw means this record failed; the caller counts it
// and carries on with the others.

import { and, eq, isNotNull } from "drizzle-orm";
import { ZodError } from "zod";
import {
  countryIntegrationSubmissions,
  documentFlags,
  DOCUMENT_FLAG_KIND,
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  INVOICE_STATUS,
  invoices,
} from "@opentab/db/schema";
import { SUPPORTED_CURRENCY_CODES } from "@/lib/currency";
import { db } from "@/lib/db";
import { ingestSourceRecord, type IngestOutcome } from "@/lib/documents";
import { addIgnored, type SyncCounts } from "./counts";
import type { MydataCursor } from "./cursor";
import { isExhausted } from "./cursor-advance";
import {
  documentPolicy,
  expenseInvoiceTypes,
  IGNORE_REASON,
  type PolicyResult,
} from "./document-policy";
import { buildExternalInvoice } from "./issued-builder";
import { toSourceRecord, type MydataDirection } from "./mapper";
import { BuildError, buildReceivedExpense } from "./received-builder";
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
  target: { inboundDocumentId: string; expenseId?: string; invoiceId?: string },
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
  await db.insert(documentFlags).values({
    orgId,
    kind: DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE,
    inboundDocumentId: target.inboundDocumentId,
    expenseId: target.expenseId ?? null,
    invoiceId: target.invoiceId ?? null,
  });
}

/**
 * What a cancellation at the tax authority does to a linked target. An
 * external invoice is a copy of a document issued elsewhere and is not ours
 * to keep, so it becomes CANCELLED (and drops out of revenue and VAT). Any
 * other target, an invoice issued here or an expense, is the user's own
 * record: it is only flagged `cancelled_in_source` and left as it is. Safe to
 * repeat. Nothing is sent to the tax authority.
 */
export async function applyCancelledTarget(
  orgId: string,
  target: { inboundDocumentId: string; expenseId?: string; invoiceId?: string },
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
) {
  switch (outcome.kind) {
    case "created":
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
export const createsAction = (
  direction: MydataDirection,
): PolicyResult["action"] => (direction === "received" ? "expense" : "invoice");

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
  const creates = createsAction(direction);
  const cancelledNew = policy.action === creates && !!invoice.cancelledByMark;
  if (ctx.dryRun) {
    return dryRunRecord(counts, policy, !!known, cancelledNew, creates);
  }
  // A row that exists is never ingested again. A half-finished one is
  // completed by the repair step at the start of the next run.
  if (known) {
    counts.skipped++;
    // The cancellation is applied after the link; a crash in between would
    // otherwise lose it for good. Applying it twice changes nothing.
    if (
      invoice.cancelledByMark &&
      (known.matchedExpenseId || known.matchedInvoiceId)
    ) {
      await applyCancelledTarget(orgId, {
        inboundDocumentId: known.id,
        expenseId: known.matchedExpenseId ?? undefined,
        invoiceId: known.matchedInvoiceId ?? undefined,
      });
    }
    return;
  }

  const ignoreReason = await ignoreReasonFor(ctx, invoice, policy);
  const outcome = await ingestSourceRecord(
    orgId,
    { ...toSourceRecord(invoice, direction), kind: policy.kind },
    {
      ...(ignoreReason ? { ignoreReason } : {}),
      // Only money documents of this direction become records. Everything
      // else is stored and left for the user.
      manualOnly: policy.action !== creates,
      // A document cancelled before it was first seen is usually reissued:
      // creating it would count the money twice. A match is still linked.
      ...(cancelledNew
        ? { ignoreIfUnmatched: IGNORE_REASON.CANCELLED_IN_SOURCE }
        : {}),
      build: (row) => buildReceivedExpense(orgId, row, invoice),
      buildInvoice: (row) => buildExternalInvoice(orgId, row, invoice),
    },
  );
  tally(
    counts,
    outcome,
    ignoreReason ?? (cancelledNew ? IGNORE_REASON.CANCELLED_IN_SOURCE : null),
  );

  if (
    invoice.cancelledByMark &&
    (outcome.kind === "created" ||
      outcome.kind === "created_invoice" ||
      outcome.kind === "linked" ||
      outcome.kind === "unmatched" ||
      outcome.kind === "flagged")
  ) {
    await applyCancelledTarget(orgId, outcome);
  }
}

/** Mirrors the filter of the repair step: whether it will draft this row. */
async function willBeRepaired(
  orgId: string,
  direction: MydataDirection,
  rowId: string,
  row: { payload: unknown; kind: string | null; currency: string | null },
): Promise<boolean> {
  const header = (row.payload as Partial<ParsedInvoice> | null)?.invoiceHeader;
  if (
    direction !== "received" ||
    row.kind === "credit_note" ||
    !header ||
    !expenseInvoiceTypes().includes(header.invoiceType) ||
    (row.currency !== null &&
      !(SUPPORTED_CURRENCY_CODES as readonly string[]).includes(row.currency))
  ) {
    return false;
  }
  const [flag] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, rowId),
      ),
    )
    .limit(1);
  return !flag;
}

/**
 * A cancellation event. A linked target is handled by `applyCancelledTarget`
 * (an external invoice is cancelled, anything else is flagged). A
 * stored row with no target yet remembers the cancellation in its payload, so
 * it is flagged as soon as the repair step creates the target. A document not
 * stored yet carries its own `cancelledByMark` when it arrives.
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
  if (row.matchedExpenseId || row.matchedInvoiceId) {
    await applyCancelledTarget(orgId, {
      inboundDocumentId: row.id,
      expenseId: row.matchedExpenseId ?? undefined,
      invoiceId: row.matchedInvoiceId ?? undefined,
    });
    return;
  }
  if (row.status === INBOUND_DOCUMENT_STATUS.UNMATCHED) {
    const [current] = await db
      .select({
        payload: inboundDocuments.rawPayloadJson,
        kind: inboundDocuments.kind,
        currency: inboundDocuments.currency,
      })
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
    // The repair step flags it once it builds the expense. A row it will
    // never pick up (not drafted by type, a person already has a flag for
    // it, or it gave up after five tries) is flagged now, on the source row
    // alone.
    if (
      current &&
      (isExhausted(cursor, event.invoiceMark) ||
        !(await willBeRepaired(orgId, ctx.direction, row.id, current)))
    ) {
      await flagCancelled(orgId, { inboundDocumentId: row.id });
    }
  }
  counts.skipped++;
}
