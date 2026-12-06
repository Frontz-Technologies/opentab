import { MAX_ATTEMPT_ENTRIES, type MydataCursor } from "./cursor";
import { compareMark, maxMark } from "./cursor-marks";

export const MAX_RECORD_ATTEMPTS = 5;

export interface PageResult {
  /** Token for the next page, or null when the chain is over. */
  continuation: { nextPartitionKey: string; nextRowKey: string } | null;
  /** MARKs of every record and event on the page, including filtered ones. */
  marks: string[];
  /** A record or event had no usable MARK. */
  partial: boolean;
  nowMs: number;
}

export interface AdvanceResult {
  cursor: MydataCursor;
  chainEnded: boolean;
  /** The finished chain was partial: the baseline did not move. */
  partialChain: boolean;
}

/**
 * Cursor after a page was fully processed. The baseline (the `mark` sent to
 * AADE) is fixed while a continuation exists. It moves to the largest MARK
 * seen only when a chain ends and no record lacked a MARK. No order is
 * assumed: the largest MARK is a max, not the last record.
 */
export function nextCursorAfterPage(
  cursor: MydataCursor,
  page: PageResult,
): AdvanceResult {
  const seen = maxMark([cursor.maxMarkSeen, ...page.marks]) ?? "0";
  const partial = cursor.partial || page.partial;
  if (page.continuation) {
    return {
      chainEnded: false,
      partialChain: false,
      cursor: {
        ...cursor,
        rev: cursor.rev + 1,
        maxMarkSeen: seen,
        partial,
        continuation: {
          ...page.continuation,
          savedAt: new Date(page.nowMs).toISOString(),
        },
      },
    };
  }
  const baselineMark =
    !partial && compareMark(seen, cursor.baselineMark) > 0
      ? seen
      : cursor.baselineMark;
  return {
    chainEnded: true,
    partialChain: partial,
    cursor: {
      ...cursor,
      rev: cursor.rev + 1,
      baselineMark,
      maxMarkSeen: partial ? seen : baselineMark,
      partial: false,
      continuation: null,
    },
  };
}

/** Count a failed attempt for a MARK. At most MAX_ATTEMPT_ENTRIES are kept. */
export function recordAttempt(
  cursor: MydataCursor,
  mark: string,
): MydataCursor {
  const attempts = { ...cursor.attempts };
  if (!(mark in attempts)) {
    const keys = Object.keys(attempts);
    if (keys.length >= MAX_ATTEMPT_ENTRIES) {
      // Full: make room by dropping the entry closest to a fresh start, and
      // give this MARK up at once. Counting it from 1 would let a long list of
      // failing MARKs evict each other and never reach the limit.
      const fewest = keys.reduce((a, b) =>
        attempts[b]! < attempts[a]! ? b : a,
      );
      delete attempts[fewest];
      attempts[mark] = MAX_RECORD_ATTEMPTS;
      return { ...cursor, attempts };
    }
  }
  attempts[mark] = (attempts[mark] ?? 0) + 1;
  return { ...cursor, attempts };
}

export function isExhausted(cursor: MydataCursor, mark: string): boolean {
  return (cursor.attempts[mark] ?? 0) >= MAX_RECORD_ATTEMPTS;
}

/** Forget the counter once a record finally succeeds. */
export function clearAttempt(cursor: MydataCursor, mark: string): MydataCursor {
  if (!(mark in cursor.attempts)) return cursor;
  const attempts = { ...cursor.attempts };
  delete attempts[mark];
  return { ...cursor, attempts };
}
