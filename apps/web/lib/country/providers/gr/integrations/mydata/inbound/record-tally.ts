// What a dispatched record adds to the run's counts, and what a dry run would do.

import type { IngestOutcome } from "@/lib/documents";
import { addIgnored, type SyncCounts } from "./counts";
import { IGNORE_REASON, type PolicyResult } from "./document-policy";
import type { MydataDirection } from "./mapper";

export function tally(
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
export const createsAction = (
  direction: MydataDirection,
): PolicyResult["action"] => (direction === "received" ? "expense" : "invoice");

/** What a run would do, from reads only. */
export function dryRunRecord(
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
