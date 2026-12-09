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

/**
 * Count a failed attempt for a MARK. At most MAX_ATTEMPT_ENTRIES are kept.
 * When the map is full a new MARK is left uncounted and nothing is evicted:
 * two hundred failing records are a fault in our code or database, and the
 * sync must wait for it instead of giving records up. The caller holds the
 * baseline for a record that is neither counted nor stored.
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
 * Cursor for a manual run: every record gets fresh attempts, and the baseline
 * moves back to just below the smallest MARK that had given up or could not
 * be read (`replayFrom`), unless that MARK is above the baseline. The baseline
 * has already passed such a record, which may have no stored row, so without
 * this it would never be fetched again. Ingest is idempotent, so reading the
 * window again is safe. The saved token is dropped because the chain restarts.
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
  // The MARK is above the baseline, so the baseline stays. While a chain is
  // running it may already have passed the point, so keep it: the next Sync
  // now goes below it. A new chain from the baseline reads it for sure, so the
  // point is dropped; a record that is still unreadable sets it again.
  if (compareMark(below, cursor.baselineMark) >= 0) {
    return cursor.continuation
      ? { ...cleared, replayFrom: cursor.replayFrom ?? null }
      : cleared;
  }
  return { ...cleared, baselineMark: below, continuation: null };
}

/**
 * Reads the whole history once, from MARK "0", for a cursor saved before
 * `replayFrom` existed: such a cursor may already have passed records that
 * were never stored. The first page saves `replayFrom: null`, so the catch-up
 * does not repeat.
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
