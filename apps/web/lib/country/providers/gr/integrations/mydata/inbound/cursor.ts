// Cursor per direction in connector_sync_state.cursor_json. MARKs are strings
// (>2^53); corrupt values reset, sync steps are idempotent.

import { createHash } from "node:crypto";
import { z } from "zod";
import { isValidMark } from "./cursor-marks";

export type MydataEnvironment = "sandbox" | "production";

const markString = z
  .string()
  .regex(/^\d{1,19}$/)
  .refine(isValidMark);

export const CONTINUATION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const MAX_ATTEMPT_ENTRIES = 200;
/** AADE's first documents with a MARK are from 2021. */
export const EARLIEST_START_DATE = "2021-01-01";

const continuationSchema = z.object({
  nextPartitionKey: z.string().min(1).max(1024),
  nextRowKey: z.string().min(1).max(1024),
  savedAt: z.string().min(1).max(40),
});

export const cursorSchema = z.object({
  v: z.literal(1),
  // Bumped by every page save; saves are conditional on the value read at page
  // start, so a late worker cannot overwrite a newer run's progress.
  rev: z.number().int().min(0),
  environment: z.enum(["sandbox", "production"]),
  accountKey: z.string().min(1).max(128),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** The `mark` sent for the whole chain; moves only when a chain ends. */
  baselineMark: markString,
  maxMarkSeen: markString,
  continuation: continuationSchema.nullable(),
  /** A record without a usable MARK was seen; the baseline must not move. */
  partial: z.boolean(),
  /** Failed attempts per MARK (see cursor-advance.ts). */
  attempts: z.record(markString, z.number().int().min(1).max(1000)),
  /**
   * Smallest MARK of a record that failed to read and may have no stored row;
   * Sync now re-reads from just below it; absent means one catch-up read.
   */
  replayFrom: markString.nullable().optional(),
});

export type MydataCursor = z.infer<typeof cursorSchema>;

export function emptyCursor(
  startDate: string,
  environment: MydataEnvironment,
  accountKey: string,
  rev = 0,
): MydataCursor {
  return {
    v: 1,
    rev,
    environment,
    accountKey,
    startDate,
    baselineMark: "0",
    maxMarkSeen: "0",
    continuation: null,
    partial: false,
    attempts: {},
    replayFrom: null,
  };
}

/** Same account on the same environment must never share a cursor with another. */
export function accountKeyFor(
  aadeUserId: string,
  environment: MydataEnvironment,
): string {
  return createHash("sha256")
    .update(`${aadeUserId}\n${environment}`)
    .digest("hex");
}

export function parseCursor(raw: unknown): MydataCursor | null {
  const parsed = cursorSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export interface CursorIdentity {
  startDate: string;
  environment: MydataEnvironment;
  accountKey: string;
}

/**
 * Cursor for this credential; missing, corrupt, or mismatched environment or
 * user id resets to a fresh one; rev keeps counting so late writers lose.
 */
export function cursorForIdentity(
  raw: unknown,
  identity: CursorIdentity,
): { cursor: MydataCursor; reset: boolean } {
  const stored = parseCursor(raw);
  if (
    stored &&
    stored.environment === identity.environment &&
    stored.accountKey === identity.accountKey
  ) {
    return { cursor: stored, reset: false };
  }
  return {
    cursor: emptyCursor(
      identity.startDate,
      identity.environment,
      identity.accountKey,
      stored?.rev ?? 0,
    ),
    reset: true,
  };
}

/** The saved token, or null when it is too old to trust (AADE gives no lifetime). */
export function usableContinuation(
  cursor: MydataCursor,
  nowMs: number,
): { nextPartitionKey: string; nextRowKey: string } | null {
  const c = cursor.continuation;
  if (!c) return null;
  const saved = Date.parse(c.savedAt);
  if (Number.isNaN(saved) || nowMs - saved > CONTINUATION_MAX_AGE_MS) {
    return null;
  }
  return { nextPartitionKey: c.nextPartitionKey, nextRowKey: c.nextRowKey };
}

/** Restart the chain from the same baseline (stale or refused token). */
export function dropContinuation(cursor: MydataCursor): MydataCursor {
  return { ...cursor, continuation: null };
}

export function isValidStartDate(date: string, today: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) {
    return false;
  }
  return date >= EARLIEST_START_DATE && date <= today;
}

/**
 * Moving the start date earlier rescans: baseline back to "0", token dropped,
 * counters cleared. Moving it later only changes the local filter.
 */
export function withStartDate(
  cursor: MydataCursor,
  startDate: string,
): MydataCursor {
  if (startDate === cursor.startDate) return cursor;
  if (startDate > cursor.startDate) return { ...cursor, startDate };
  return {
    ...cursor,
    startDate,
    baselineMark: "0",
    maxMarkSeen: "0",
    continuation: null,
    partial: false,
    attempts: {},
    replayFrom: null,
  };
}
