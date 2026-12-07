// Completes received documents that a crash left half-finished: the source row
// was stored but the expense was not created. The builder is idempotent per
// MARK, so running it again can never make a second expense.

import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  ne,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import {
  documentFlags,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { SUPPORTED_CURRENCY_CODES } from "@/lib/currency";
import {
  isLegitimatelyUnmatched,
  resumeSourceRecord,
  type IngestOutcome,
} from "@/lib/documents";
import { addFailed, addIgnored, type SyncCounts } from "./counts";
import type { MydataCursor } from "./cursor";
import { clearAttempt, isExhausted, recordAttempt } from "./cursor-advance";
import {
  documentPolicy,
  expenseInvoiceTypes,
  IGNORE_REASON,
} from "./document-policy";
import { buildExternalInvoice } from "./issued-builder";
import type { MydataDirection } from "./mapper";
import {
  applyCancelledTarget,
  createsAction,
  failureCode,
  sourceForDirection,
} from "./record-dispatch";
import { buildReceivedExpense, payloadAsInvoice } from "./received-builder";

/** Rows looked at per run; the rest wait for the next run. */
const REPAIR_BATCH = 500;

/** Counts what a repaired row turned into. */
function tallyRepair(counts: SyncCounts, outcome: IngestOutcome): void {
  if (outcome.kind === "ignored") {
    addIgnored(counts, IGNORE_REASON.CANCELLED_IN_SOURCE);
  } else if (outcome.kind === "created" || outcome.kind === "created_invoice") {
    counts.created++;
  } else if (outcome.kind === "linked") counts.linked++;
  else if (outcome.kind === "flagged") counts.flagged++;
}

/**
 * Finds received rows that are still UNMATCHED with no target and builds the
 * expense for each one that should have one. Rows that stay unmatched on
 * purpose are left alone: credit notes, an open flag, a currency without a
 * rate, and the types the user records by hand. A row that fails five times is
 * left for the user. Returns the cursor with the updated attempt counters.
 */
export async function completeUnfinished(
  orgId: string,
  cursor: MydataCursor,
  counts: SyncCounts,
  direction: MydataDirection = "received",
): Promise<MydataCursor> {
  const received = direction === "received";
  const gaveUp = Object.keys(cursor.attempts).filter((m) =>
    isExhausted(cursor, m),
  );
  const rows = await db
    .select()
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, sourceForDirection(direction)),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
        isNull(inboundDocuments.matchedExpenseId),
        isNull(inboundDocuments.matchedInvoiceId),
        ne(inboundDocuments.kind, "credit_note"),
        // Only the types that become records (expenses or invoices, the
        // same types): rows that stay unmatched on purpose must not fill the
        // batch and starve the others.
        inArray(
          sql`(${inboundDocuments.rawPayloadJson} -> 'invoiceHeader' ->> 'invoiceType')`,
          expenseInvoiceTypes(),
        ),
        // Same for a currency that can never be drafted (an issued document
        // only becomes an invoice in euro) and a row a person already has a
        // flag for (of any status).
        or(
          isNull(inboundDocuments.currency),
          inArray(
            inboundDocuments.currency,
            received ? [...SUPPORTED_CURRENCY_CODES] : ["EUR"],
          ),
        ),
        notExists(
          db
            .select({ one: sql`1` })
            .from(documentFlags)
            .where(
              and(
                eq(documentFlags.orgId, orgId),
                eq(documentFlags.inboundDocumentId, inboundDocuments.id),
              ),
            ),
        ),
        gaveUp.length > 0
          ? notInArray(inboundDocuments.externalRef, gaveUp)
          : undefined,
      ),
    )
    .orderBy(asc(inboundDocuments.createdAt))
    .limit(REPAIR_BATCH);

  let next = cursor;
  for (const row of rows) {
    const mark = row.externalRef;
    if (!mark || !row.rawPayloadJson) continue;
    try {
      const invoice = payloadAsInvoice(row.rawPayloadJson);
      const policy = documentPolicy(
        invoice.invoiceHeader.invoiceType,
        received ? "received" : "issued",
      );
      if (policy.action !== createsAction(direction)) continue;
      if (await isLegitimatelyUnmatched(orgId, row.id)) continue;
      // Matched and flagged like a new record before anything is created.
      const outcome = await resumeSourceRecord(orgId, row.id, {
        build: (r) => buildReceivedExpense(orgId, r, invoice),
        buildInvoice: (r) => buildExternalInvoice(orgId, r, invoice),
        // The payload may carry a cancellation that arrived after the row.
        ...(invoice.cancelledByMark
          ? { ignoreIfUnmatched: IGNORE_REASON.CANCELLED_IN_SOURCE }
          : {}),
      });
      if (!outcome) continue;
      next = clearAttempt(next, mark);
      tallyRepair(counts, outcome);
      if (
        invoice.cancelledByMark &&
        (outcome.kind === "created" ||
          outcome.kind === "created_invoice" ||
          outcome.kind === "linked")
      ) {
        await applyCancelledTarget(orgId, outcome);
      }
    } catch (err) {
      next = recordAttempt(next, mark);
      addFailed(counts, mark, failureCode(err));
    }
  }
  return next;
}
