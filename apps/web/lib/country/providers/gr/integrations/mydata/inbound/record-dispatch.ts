// Dispatches one invoice record: policy types it, documents stores and links
// it, the builder drafts the expense. A throw fails this record; the caller
// counts it.

import { and, asc, eq, isNotNull, ne, notExists, or, sql } from "drizzle-orm";
import { ZodError } from "zod";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  CREDIT_NOTE_STATUS,
  creditNotes,
  documentFlags,
  documents,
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
import type { Kind } from "@/lib/books";
import { DOCUMENT_READ_KINDS } from "@/lib/documents/read-kinds";
import { cancelSaleDocument } from "./cancel-sale-document";
import { confirmSentCopy, raiseStatedDiffers } from "./confirm-sent-copy";
import { buildExternalCreditNote } from "./credit-builder";
import { buildExternalInvoice } from "./issued-builder";
import { buildSaleDocument } from "./sale-document-builder";
import { toSourceRecord, type MydataDirection } from "./mapper";
import { fillMissingVat } from "./fill-vat";
import { BuildError, prepareReceived } from "./received-builder";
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
  /** Kinds stored in `document`, as the readers decide; the old tables for the rest. */
  documentKinds?: readonly Kind[];
}

/**
 * What settles a stored row: one place for the live sync and the repair, so
 * that no path writes to the old tables for a kind that is stored in `document`.
 */
export function settleOptionsFor(
  orgId: string,
  invoice: ParsedInvoice,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Pick<
  IngestOptions,
  "afterLink" | "prepare" | "documentKinds" | "buildInvoice" | "buildCreditNote"
> {
  return {
    afterLink: fillMissingVat,
    prepare: (row: InboundDocument) => prepareReceived(orgId, row, invoice),
    documentKinds,
    buildInvoice: async (row: InboundDocument) =>
      documentKinds.includes("invoice")
        ? {
            invoiceId: (
              await buildSaleDocument(db, orgId, row, invoice, "invoice")
            ).documentId,
          }
        : buildExternalInvoice(orgId, row, invoice),
    buildCreditNote: async (row: InboundDocument) =>
      documentKinds.includes("credit_note")
        ? {
            creditNoteId: (
              await buildSaleDocument(db, orgId, row, invoice, "credit_note")
            ).documentId,
          }
        : buildExternalCreditNote(orgId, row, invoice),
  };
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
      id: inboundDocuments.id,
      status: inboundDocuments.status,
      matchedExpenseId: inboundDocuments.matchedExpenseId,
      matchedInvoiceId: inboundDocuments.matchedInvoiceId,
      matchedCreditNoteId: inboundDocuments.matchedCreditNoteId,
      documentId: inboundDocuments.documentId,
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
 * Raises `cancelled_in_source` on a linked target. Never raised twice for the
 * same source row, open or handled.
 */
async function flagCancelled(
  orgId: string,
  target: {
    inboundDocumentId: string;
    expenseId?: string;
    invoiceId?: string;
    creditNoteId?: string;
    documentId?: string;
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
      documentId: target.documentId ?? null,
    })
    .onConflictDoNothing();
}

/**
 * External invoice or credit note: a copy of a document issued elsewhere, so it
 * becomes CANCELLED and drops out of revenue and VAT. Any other target is the
 * user's own record: flagged `cancelled_in_source`. Safe to repeat. Nothing is
 * sent to the tax authority.
 */
export async function applyCancelledTarget(
  orgId: string,
  target: {
    inboundDocumentId: string;
    expenseId?: string;
    invoiceId?: string;
    creditNoteId?: string;
    /** A sale or bill in `document`: a sale issued elsewhere is voided, anything else gets a card. */
    documentId?: string;
  },
): Promise<void> {
  // With a sale kind on, the target of a new or linked row is a document.
  const asDocument =
    target.documentId ?? target.invoiceId ?? target.creditNoteId;
  if (asDocument) {
    const outcome = await db.transaction((tx) =>
      cancelSaleDocument(tx, orgId, asDocument),
    );
    const { invoiceId: _i, creditNoteId: _c, ...rest } = target;
    if (outcome === "waiting") return keepWaiting(orgId, target);
    if (outcome === "person" || (outcome === "gone" && target.documentId)) {
      return flagCancelled(orgId, { ...rest, documentId: asDocument });
    }
    if (outcome !== "gone") return;
  }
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

/**
 * A cancellation that waits for a closed period: the row keeps it in its
 * payload, and `retryWaitingCancels` tries again on every run.
 */
async function keepWaiting(
  orgId: string,
  target: { inboundDocumentId: string },
): Promise<void> {
  await db
    .update(inboundDocuments)
    .set({
      rawPayloadJson: sql`coalesce(${inboundDocuments.rawPayloadJson}, '{}'::jsonb) || jsonb_build_object('cancelledByMark', coalesce(${inboundDocuments.rawPayloadJson} ->> 'cancelledByMark', 'pending'))`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboundDocuments.id, target.inboundDocumentId),
        eq(inboundDocuments.orgId, orgId),
      ),
    );
}

/**
 * The last step of a run: sale documents whose source cancellation waited (a
 * closed period) are tried again, oldest first, a batch at a time. Rows that
 * already have a card are left alone.
 */
export async function retryWaitingCancels(orgId: string): Promise<void> {
  const rows = await db
    .select({
      id: inboundDocuments.id,
      documentId: inboundDocuments.documentId,
    })
    .from(inboundDocuments)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, inboundDocuments.orgId),
        eq(documents.id, inboundDocuments.documentId),
      ),
    )
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED),
        isNotNull(
          sql`${inboundDocuments.rawPayloadJson} ->> 'cancelledByMark'`,
        ),
        eq(documents.issuer, "external"),
        eq(documents.status, "issued"),
        notExists(
          db
            .select({ one: sql`1` })
            .from(documentFlags)
            .where(
              and(
                eq(documentFlags.orgId, orgId),
                eq(documentFlags.inboundDocumentId, inboundDocuments.id),
                eq(documentFlags.kind, DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(inboundDocuments.updatedAt))
    .limit(200);
  for (const row of rows) {
    await applyCancelledTarget(orgId, {
      inboundDocumentId: row.id,
      documentId: row.documentId!,
    });
  }
}

/** The card for a record that contradicts our sent copy, or cancels one that is not void. */
async function raiseSentCard(
  orgId: string,
  sent: Awaited<ReturnType<typeof confirmSentCopy>>,
  inboundDocumentId: string,
): Promise<void> {
  if (sent.kind === "differs") {
    await raiseStatedDiffers(db, orgId, inboundDocumentId, sent.documentId);
  } else if (sent.kind === "cancelled" && !sent.voided) {
    await flagCancelled(orgId, {
      inboundDocumentId,
      documentId: sent.documentId,
    });
  }
}

/** True when the MARK is a credit note OpenTab itself submitted; a MARK a person stated is no proof. */
export async function isOwnCreditNote(
  orgId: string,
  mark: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: countryIntegrationSubmissions.id })
    .from(countryIntegrationSubmissions)
    .leftJoin(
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
        or(
          isNotNull(countryIntegrationSubmissions.creditNoteId),
          eq(documents.kind, "credit_note"),
        ),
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
  if (
    known.matchedExpenseId ||
    known.matchedInvoiceId ||
    known.matchedCreditNoteId ||
    known.documentId
  ) {
    await applyCancelledTarget(orgId, {
      inboundDocumentId: known.id,
      expenseId: known.matchedExpenseId ?? undefined,
      invoiceId: known.matchedInvoiceId ?? undefined,
      creditNoteId: known.matchedCreditNoteId ?? undefined,
      documentId: known.documentId ?? undefined,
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
  // Our own sent copy that this record confirms (or contradicts).
  const saleKind = policy.action === "credit" ? "credit_note" : "invoice";
  const sent =
    direction === "transmitted" &&
    (policy.action === "invoice" || policy.action === "credit") &&
    (ctx.documentKinds ?? DOCUMENT_READ_KINDS).includes(saleKind)
      ? await confirmSentCopy(db, orgId, invoice, saleKind)
      : ({ kind: "none" } as const);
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
    ...settleOptionsFor(orgId, invoice, ctx.documentKinds),
  };
  if (known) {
    await raiseSentCard(orgId, sent, known.id);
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
  await raiseSentCard(orgId, sent, outcome.inboundDocumentId);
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
  if (
    row.matchedExpenseId ||
    row.matchedInvoiceId ||
    row.matchedCreditNoteId ||
    row.documentId
  ) {
    await applyCancelledTarget(orgId, {
      inboundDocumentId: row.id,
      expenseId: row.matchedExpenseId ?? undefined,
      invoiceId: row.matchedInvoiceId ?? undefined,
      creditNoteId: row.matchedCreditNoteId ?? undefined,
      documentId: row.documentId ?? undefined,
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
    // Repair applies it when it builds the target, or ignores the row with no
    // flag. A row repair will never pick up (not a money type, already flagged,
    // gave up) is flagged now, on the source row alone.
    if (
      current &&
      !(await willBeRepaired(orgId, ctx.direction, cursor, row.id))
    ) {
      await flagCancelled(orgId, { inboundDocumentId: row.id });
    }
  }
  counts.skipped++;
}
