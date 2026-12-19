import { MAX_ATTEMPT_ENTRIES, type MydataCursor } from "./cursor";
import { compareMark, maxMark, minMark } from "./cursor-marks";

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
 * Cursor after a page is fully processed. The baseline stays fixed while a
 * continuation exists; it moves to the largest MARK seen only when the chain
 * ends and no record lacked a MARK.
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

/**
 * Keeps at most MAX_ATTEMPT_ENTRIES attempts; when full, a new MARK is
 * uncounted and nothing is evicted, so the caller holds the baseline.
 */
export function recordAttempt(
  cursor: MydataCursor,
  mark: string,
): MydataCursor {
  if (
    !(mark in cursor.attempts) &&
    Object.keys(cursor.attempts).length >= MAX_ATTEMPT_ENTRIES
  ) {
    return cursor;
  }
  return {
    ...cursor,
    attempts: { ...cursor.attempts, [mark]: (cursor.attempts[mark] ?? 0) + 1 },
  };
}

/**
 * Manual run: fresh attempts, and the baseline moves just below the smallest
 * given-up or unreadable MARK (replayFrom), unless that MARK is above it. The
 * baseline already passed such a record, which may have no stored row. Ingest
 * is idempotent, so re-reading is safe; the saved token is dropped.
 */
export function restartFromGivenUp(cursor: MydataCursor): MydataCursor {
  const gaveUp = Object.keys(cursor.attempts).filter((m) =>
    isExhausted(cursor, m),
  );
  // A record that is still unreadable sets `replayFrom` again as it is met.
  const cleared = { ...cursor, attempts: {}, replayFrom: null };
  const smallest = minMark(
    cursor.replayFrom ? [...gaveUp, cursor.replayFrom] : gaveUp,
  );
  if (smallest === null) return cleared;
  const below = (BigInt(smallest) - BigInt(1)).toString();
  // MARK is above the baseline, so the baseline stays. A running chain may
  // already have passed it: keep replayFrom. A new chain reads it: drop it.
  if (compareMark(below, cursor.baselineMark) >= 0) {
    return cursor.continuation ? { ...cleared, replayFrom: smallest } : cleared;
  }
  return { ...cleared, baselineMark: below, continuation: null };
}

/**
 * Reads the whole history from MARK "0" for a cursor saved before replayFrom
 * existed: it may have passed records that were never stored. The first page
 * saves replayFrom: null, so this runs once.
 */
export function catchUpFromStart(cursor: MydataCursor): MydataCursor {
  return {
    ...cursor,
    baselineMark: "0",
    maxMarkSeen: "0",
    continuation: null,
    partial: false,
    attempts: {},
    replayFrom: null,
  };
}

/** Remember the smallest MARK that could not be read. */
export function noteReplay(cursor: MydataCursor, mark: string): MydataCursor {
  const smallest = minMark(
    cursor.replayFrom ? [cursor.replayFrom, mark] : [mark],
  );
  return smallest === cursor.replayFrom
    ? cursor
    : { ...cursor, replayFrom: smallest };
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
