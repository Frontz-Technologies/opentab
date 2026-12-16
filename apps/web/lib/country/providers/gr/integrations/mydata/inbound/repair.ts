// Builds the record still missing for a stored myDATA row: an expense or invoice
// a crash left half-finished, or a 5.1, 5.2 or 11.4 credit note an earlier sync
// stored without building it. The builders are idempotent per MARK, so running
// it again never makes a second one.

import { asc } from "drizzle-orm";
import { inboundDocuments } from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  isLegitimatelyUnmatched,
  resumeSourceRecord,
  type IngestOutcome,
} from "@/lib/documents";
import { addFailed, addIgnored, type SyncCounts } from "./counts";
import type { MydataCursor } from "./cursor";
import { clearAttempt, recordAttempt } from "./cursor-advance";
import { documentPolicy, IGNORE_REASON } from "./document-policy";
import { buildExternalInvoice } from "./issued-builder";
import type { MydataDirection } from "./mapper";
import { buildExternalCreditNote } from "./credit-builder";
import {
  applyCancelledTarget,
  creatingAction,
  failureCode,
} from "./record-dispatch";
import { fillMissingVat } from "./fill-vat";
import { repairPurchaseSuppliers } from "./purchase-repair";
import { buildReceivedExpense, payloadAsInvoice } from "./received-builder";
import { repairableRows } from "./repair-filter";

/** Rows looked at per run; the rest wait for the next run. */
const REPAIR_BATCH = 500;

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
 * Finds rows of one direction that are still UNMATCHED with no target and
 * builds the expense (received) or invoice (issued) for each one that should
 * have one (a credit note of a built type gets its credit note or negative
 * expense). Rows that stay unmatched on purpose are left alone: the other
 * credit note types, an open flag, a currency without a rate, and the types the user records by
 * hand. A row that fails five times is left for the user. Returns the cursor
 * with the updated attempt counters.
 */
export async function completeUnfinished(
  orgId: string,
  cursor: MydataCursor,
  counts: SyncCounts,
  direction: MydataDirection = "received",
): Promise<MydataCursor> {
  const received = direction === "received";
  // Rows stored before purchases were understood name the business as supplier.
  if (!received) await repairPurchaseSuppliers(orgId);
  const rows = await db
    .select()
    .from(inboundDocuments)
    .where(repairableRows(orgId, direction, cursor))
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
        afterLink: fillMissingVat,
        build: (r) => buildReceivedExpense(orgId, r, invoice),
        buildInvoice: (r) => buildExternalInvoice(orgId, r, invoice),
        buildCreditNote: (r) => buildExternalCreditNote(orgId, r, invoice),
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
      next = recordAttempt(next, mark);
      addFailed(counts, mark, failureCode(err));
    }
  }
  return next;
}
