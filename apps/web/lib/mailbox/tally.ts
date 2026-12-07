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
  /**
   * Mails given up after repeated failures (date and uid only), kept from run
   * to run until the user re-reads the folder, so the status screen can list
   * them and offer a retry. Absent when there are none.
   */
  givenUp?: SkippedItem[];
  /** Why the run stopped before the last message, when a cap ended it. */
  pausedBy?: "run_limit" | "day_limit";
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

/** One entry per mail: a mail given up again after a reset replaces its old one. */
function mergeGivenUp(
  a: readonly SkippedItem[] = [],
  b: readonly SkippedItem[] = [],
): SkippedItem[] {
  const given = new Map<number, SkippedItem>();
  for (const item of [...a, ...b]) {
    given.delete(item.uid ?? -1);
    given.set(item.uid ?? -1, item);
  }
  return [...given.values()].slice(-MAX_RECENT_SKIPPED);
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
  const givenUp = mergeGivenUp(a.givenUp, b.givenUp);
  const pausedBy = b.pausedBy ?? a.pausedBy;
  const sum = (
    key: "processed" | "skipped" | "messages" | "received" | "known",
  ) => (a[key] ?? 0) + (b[key] ?? 0);
  return {
    ...(givenUp.length > 0 ? { givenUp } : {}),
    ...(pausedBy ? { pausedBy } : {}),
    processed: sum("processed"),
    skipped: sum("skipped"),
    reset: a.reset === true || b.reset === true,
    messages: sum("messages"),
    received: sum("received"),
    known: sum("known"),
    skippedByReason: reasons,
    recentSkipped: recent,
  };
}
