// Counters for one chain, stored in connector_sync_state.last_counts_json;
// follow-up runs add to them. Lists are
// capped so a bad feed cannot grow the row without bound; totals stay exact.

import type { AmountReason } from "./xsd-numbers";

export interface SyncCounts {
  created: number;
  /** Credit notes made: an external credit note, or a negative expense. */
  createdCredit: number;
  linked: number;
  /** Left for the user: an open flag was raised on the matching record. */
  flagged: number;
  /** Stored and left for the user (credit notes, self-recorded types, no rate). */
  unmatched: number;
  skipped: number;
  beforeStart: number;
  wouldCreate: number;
  wouldLink: number;
  ignored: Record<string, number>;
  rejected: {
    mark: string | null;
    path: string;
    /** Reason code for a number that was refused; never the value. */
    reason?: AmountReason;
  }[];
  failed: { mark: string | null; code: string }[];
  failedTotal: number;
  rejectedTotal: number;
}

export const MAX_REJECTED = 100;
export const MAX_FAILED = 50;

export function emptyCounts(): SyncCounts {
  return {
    created: 0,
    createdCredit: 0,
    linked: 0,
    flagged: 0,
    unmatched: 0,
    skipped: 0,
    beforeStart: 0,
    wouldCreate: 0,
    wouldLink: 0,
    ignored: Object.create(null) as Record<string, number>,
    rejected: [],
    failed: [],
    failedTotal: 0,
    rejectedTotal: 0,
  };
}

export function addIgnored(c: SyncCounts, reason: string): void {
  c.ignored[reason] = (c.ignored[reason] ?? 0) + 1;
}

export function addRejected(
  c: SyncCounts,
  mark: string | null,
  path: string,
  reason?: AmountReason | null,
): void {
  c.rejectedTotal++;
  if (c.rejected.length < MAX_REJECTED) {
    c.rejected.push(reason ? { mark, path, reason } : { mark, path });
  }
}

export function addFailed(
  c: SyncCounts,
  mark: string | null,
  code: string,
): void {
  c.failedTotal++;
  if (c.failed.length < MAX_FAILED) c.failed.push({ mark, code });
}

export function mergeCounts(a: SyncCounts, b: SyncCounts): SyncCounts {
  const ignored = Object.create(null) as Record<string, number>;
  for (const src of [a.ignored, b.ignored]) {
    for (const k of Object.keys(src)) ignored[k] = (ignored[k] ?? 0) + src[k]!;
  }
  return {
    created: a.created + b.created,
    createdCredit: a.createdCredit + b.createdCredit,
    linked: a.linked + b.linked,
    flagged: a.flagged + b.flagged,
    unmatched: a.unmatched + b.unmatched,
    skipped: a.skipped + b.skipped,
    beforeStart: a.beforeStart + b.beforeStart,
    wouldCreate: a.wouldCreate + b.wouldCreate,
    wouldLink: a.wouldLink + b.wouldLink,
    ignored,
    rejected: [...a.rejected, ...b.rejected].slice(0, MAX_REJECTED),
    failed: [...a.failed, ...b.failed].slice(0, MAX_FAILED),
    failedTotal: a.failedTotal + b.failedTotal,
    rejectedTotal: a.rejectedTotal + b.rejectedTotal,
  };
}
