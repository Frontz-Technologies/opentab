// Builds the missing record for a stored myDATA row: an expense or invoice a
// crash left half-finished, or a 5.1, 5.2 or 11.4 credit note an earlier sync
// stored unbuilt. Builders are idempotent per MARK, so reruns create no
// duplicates.

import { asc } from "drizzle-orm";
import { inboundDocuments } from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  isLegitimatelyUnmatched,
  resumeSourceRecord,
  type IngestOutcome,
} from "@/lib/documents";
import { confirmSentAttempts } from "./confirm-sent-attempts";
import { linkStoredCredits } from "./credit-links";
import { addFailed, addIgnored, type SyncCounts } from "./counts";
import type { MydataCursor } from "./cursor";
import { clearAttempt, recordAttempt } from "./cursor-advance";
import { documentPolicy, IGNORE_REASON } from "./document-policy";
import type { MydataDirection } from "./mapper";
import {
  applyCancelledTarget,
  creatingAction,
  failureCode,
  isWaiting,
  noteSourceFailure,
  readKindsNow,
  settleOptionsFor,
  sourceForDirection,
} from "./record-dispatch";
import { payloadAsInvoice } from "./received-builder";
import { retryWaitingCancels } from "./retry-waiting-cancels";
import { repairableRows } from "./repair-filter";

/** Rows looked at per run; the rest wait for the next run. */
const REPAIR_BATCH = 500;

/** The last step of a sync run: links stored credit notes to invoices that arrived since, settles our own sends that a stored record answers, and tries waiting cancellations again. */
export const linkWaitingCredits = async (orgId: string) => {
  await linkStoredCredits(db, orgId);
  await confirmSentAttempts(db, orgId, readKindsNow());
  await retryWaitingCancels(db, orgId);
};

/** Counts what a repaired row turned into. */
function tallyRepair(
  counts: SyncCounts,
  outcome: IngestOutcome,
  credit: boolean,
): void {
  if (outcome.kind === "ignored") {
    addIgnored(counts, IGNORE_REASON.CANCELLED_IN_SOURCE);
  } else if (outcome.kind === "created_invoice") {
    counts.created++;
  } else if (
    outcome.kind === "created" ||
    outcome.kind === "created_credit_note"
  ) {
    if (credit) counts.createdCredit++;
    else counts.created++;
  } else if (outcome.kind === "linked") counts.linked++;
  else if (outcome.kind === "flagged") counts.flagged++;
}

/**
 * Builds the expense or invoice for UNMATCHED rows of one direction that should
 * have one. Rows unmatched on purpose are left alone; a row failing five times
 * is left for the user. Returns the cursor with updated attempt counters.
 */
export async function completeUnfinished(
  orgId: string,
  cursor: MydataCursor,
  counts: SyncCounts,
  direction: MydataDirection = "received",
  batch = REPAIR_BATCH,
): Promise<MydataCursor> {
  const received = direction === "received";
  const rows = await db
    .select()
    .from(inboundDocuments)
    .where(repairableRows(orgId, direction, cursor))
    .orderBy(asc(inboundDocuments.createdAt))
    .limit(batch);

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
      const creates = creatingAction(
        direction,
        policy,
        invoice.invoiceHeader.invoiceType,
      );
      if (policy.action !== creates) continue;
      if (await isLegitimatelyUnmatched(orgId, row.id, creates === "credit")) {
        continue;
      }
      // Matched and flagged like a new record before anything is created.
      const outcome = await resumeSourceRecord(orgId, row.id, {
        ...settleOptionsFor(orgId, invoice),
        // The payload may carry a cancellation that arrived after the row.
        ...(invoice.cancelledByMark
          ? { ignoreIfUnmatched: IGNORE_REASON.CANCELLED_IN_SOURCE }
          : {}),
      });
      if (!outcome) continue;
      next = clearAttempt(next, mark);
      tallyRepair(counts, outcome, policy.kind === "credit_note");
      if (
        invoice.cancelledByMark &&
        (outcome.kind === "created" ||
          outcome.kind === "created_invoice" ||
          outcome.kind === "created_credit_note" ||
          outcome.kind === "linked")
      ) {
        await applyCancelledTarget(orgId, outcome);
      }
    } catch (err) {
      if (!isWaiting(err)) next = recordAttempt(next, mark);
      addFailed(counts, mark, failureCode(err));
      await noteSourceFailure(orgId, sourceForDirection(direction), mark, err);
    }
  }
  return next;
}
