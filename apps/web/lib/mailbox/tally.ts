import { MAX_RECENT_SKIPPED } from "./limits";
import { cleanName } from "./sniff";

/** A file or message we gave up on. Never a subject, sender or Message-ID. */
export interface SkippedItem {
  reason: string;
  /** Cleaned file name, empty when the item is a whole message. */
  name: string;
  /** ISO day of the mail, or null. */
  date: string | null;
  uid?: number;
}

/** What one run reports in `last_counts_json`. */
export interface RunCounts {
  processed: number;
  skipped: number;
  reset: boolean;
  messages: number;
  received: number;
  known: number;
  skippedByReason: Record<string, number>;
  recentSkipped: SkippedItem[];
}

export function emptyCounts(): RunCounts {
  return {
    processed: 0,
    skipped: 0,
    reset: false,
    messages: 0,
    received: 0,
    known: 0,
    skippedByReason: {},
    recentSkipped: [],
  };
}

/**
 * Adds a new item and keeps the newest `max`. Names are cleaned (control and
 * bidi characters out) and cut to 80 characters; the input is not changed.
 */
export function pushRecentSkipped(
  ring: readonly SkippedItem[],
  item: SkippedItem,
  max = MAX_RECENT_SKIPPED,
): SkippedItem[] {
  const clean: SkippedItem = { ...item, name: cleanName(item.name, 80) };
  return [...ring, clean].slice(-max);
}

/** Sums two tallies of the same run. Counts only add up; nothing is replaced. */
export function mergeCounts(
  a: Partial<RunCounts>,
  b: Partial<RunCounts>,
): RunCounts {
  const reasons: Record<string, number> = { ...a.skippedByReason };
  for (const [reason, n] of Object.entries(b.skippedByReason ?? {})) {
    reasons[reason] = (reasons[reason] ?? 0) + n;
  }
  let recent: SkippedItem[] = [];
  for (const item of [...(a.recentSkipped ?? []), ...(b.recentSkipped ?? [])]) {
    recent = pushRecentSkipped(recent, item);
  }
  return {
    processed: (a.processed ?? 0) + (b.processed ?? 0),
    skipped: (a.skipped ?? 0) + (b.skipped ?? 0),
    reset: a.reset === true || b.reset === true,
    messages: (a.messages ?? 0) + (b.messages ?? 0),
    received: (a.received ?? 0) + (b.received ?? 0),
    known: (a.known ?? 0) + (b.known ?? 0),
    skippedByReason: reasons,
    recentSkipped: recent,
  };
}
