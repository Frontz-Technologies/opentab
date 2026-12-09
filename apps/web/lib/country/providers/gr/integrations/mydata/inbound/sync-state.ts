// Reads and writes connector_sync_state for the two myDATA directions. Every
// query carries the organisation id. The cursor is saved with a revision
// check, so a stalled worker that wakes up late cannot overwrite the progress
// of a newer run.

import { and, eq, like, or, sql } from "drizzle-orm";
import { connectorSyncStates } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { parseCursor, type MydataCursor } from "./cursor";
import type { SyncCounts } from "./counts";

export const MYDATA_CONNECTOR = {
  received: "mydata:received",
  transmitted: "mydata:transmitted",
} as const;

export type MydataConnector =
  (typeof MYDATA_CONNECTOR)[keyof typeof MYDATA_CONNECTOR];

export const ALL_MYDATA_CONNECTORS: MydataConnector[] = [
  MYDATA_CONNECTOR.received,
  MYDATA_CONNECTOR.transmitted,
];

export const SYNC_ERROR = {
  AUTH: "auth",
  CREDENTIALS_REMOVED: "credentials_removed",
} as const;

export interface SyncState {
  /** Stored cursor value as read; may be corrupt or missing. */
  rawCursor: unknown;
  /** The stored cursor when it is valid. */
  cursor: MydataCursor | null;
  /**
   * Revision of the stored value even when the cursor itself does not parse
   * (for example one written by a newer version). Pass it to saveCursor.
   */
  rev: number | null;
  lastError: string | null;
  /** Last write, which is the time of the last error when there is one. */
  updatedAt: Date;
}

function where(orgId: string, connector: MydataConnector) {
  return and(
    eq(connectorSyncStates.orgId, orgId),
    eq(connectorSyncStates.connector, connector),
  );
}

function storedRev(raw: unknown): number | null {
  const rev = (raw as { rev?: unknown } | null)?.rev;
  return typeof rev === "number" && Number.isInteger(rev) && rev >= 0
    ? rev
    : null;
}

export async function readSyncState(
  orgId: string,
  connector: MydataConnector,
): Promise<SyncState | null> {
  const [row] = await db
    .select({
      cursorJson: connectorSyncStates.cursorJson,
      lastError: connectorSyncStates.lastError,
      updatedAt: connectorSyncStates.updatedAt,
    })
    .from(connectorSyncStates)
    .where(where(orgId, connector));
  if (!row) return null;
  return {
    rawCursor: row.cursorJson,
    cursor: parseCursor(row.cursorJson),
    rev: storedRev(row.cursorJson),
    lastError: row.lastError,
    updatedAt: row.updatedAt,
  };
}

/** Makes sure the row exists, without marking a run. */
export async function ensureSyncState(
  orgId: string,
  connector: MydataConnector,
): Promise<void> {
  await db
    .insert(connectorSyncStates)
    .values({ orgId, connector })
    .onConflictDoNothing();
}

/**
 * Makes sure the row exists and marks the start of a run. The error of an
 * earlier run is cleared: a row with an error is a finished run, so a run in
 * progress is told apart from a failed one.
 */
export async function markRunStarted(
  orgId: string,
  connector: MydataConnector,
): Promise<void> {
  const now = new Date();
  await db
    .insert(connectorSyncStates)
    .values({ orgId, connector, lastStartedAt: now })
    .onConflictDoUpdate({
      target: [connectorSyncStates.orgId, connectorSyncStates.connector],
      set: { lastStartedAt: now, lastError: null, updatedAt: now },
    });
}

/**
 * Saves the cursor only if the stored revision is still `expectedRev` (null:
 * nothing valid is stored). Returns false when another run moved the cursor;
 * nothing is written then.
 */
export async function saveCursor(
  orgId: string,
  connector: MydataConnector,
  cursor: MydataCursor,
  expectedRev: number | null,
): Promise<boolean> {
  const unchanged =
    expectedRev === null
      ? sql`(${connectorSyncStates.cursorJson} -> 'rev') IS NULL`
      : sql`(${connectorSyncStates.cursorJson} ->> 'rev') = ${String(expectedRev)}`;
  const updated = await db
    .update(connectorSyncStates)
    .set({ cursorJson: cursor, updatedAt: new Date() })
    .where(and(where(orgId, connector), unchanged))
    .returning({ id: connectorSyncStates.id });
  return updated.length === 1;
}

/** The stored counts of the current chain, or null when none are stored or they do not have the SyncCounts shape. */
export async function readLastCounts(
  orgId: string,
  connector: MydataConnector,
): Promise<SyncCounts | null> {
  const [row] = await db
    .select({ counts: connectorSyncStates.lastCountsJson })
    .from(connectorSyncStates)
    .where(where(orgId, connector));
  const c = row?.counts as Partial<SyncCounts> | null | undefined;
  const numbers = [
    c?.created,
    c?.linked,
    c?.flagged,
    c?.unmatched,
    c?.skipped,
    c?.beforeStart,
    c?.wouldCreate,
    c?.wouldLink,
    c?.failedTotal,
    c?.rejectedTotal,
  ];
  const usable =
    !!c &&
    Array.isArray(c.rejected) &&
    Array.isArray(c.failed) &&
    typeof c.ignored === "object" &&
    c.ignored !== null &&
    numbers.every((n) => typeof n === "number");
  return usable ? (c as SyncCounts) : null;
}

export async function finishRun(
  orgId: string,
  connector: MydataConnector,
  counts: SyncCounts,
  lastError: string | null = null,
): Promise<void> {
  const now = new Date();
  await db
    .update(connectorSyncStates)
    .set({
      lastCountsJson: counts,
      lastError,
      ...(lastError === null ? { lastSuccessAt: now } : {}),
      updatedAt: now,
    })
    .where(where(orgId, connector));
}

/** Stores an error code (never a message or response text) on both directions. */
export async function recordSyncError(
  orgId: string,
  code: string,
): Promise<void> {
  const now = new Date();
  for (const connector of ALL_MYDATA_CONNECTORS) {
    await db
      .insert(connectorSyncStates)
      .values({ orgId, connector, lastError: code })
      .onConflictDoUpdate({
        target: [connectorSyncStates.orgId, connectorSyncStates.connector],
        set: { lastError: code, updatedAt: now },
      });
  }
}

/** After valid credentials are saved: forget a stored `auth` error. */
export async function clearAuthError(orgId: string): Promise<number> {
  const cleared = await db
    .update(connectorSyncStates)
    .set({ lastError: null, updatedAt: new Date() })
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        or(
          eq(connectorSyncStates.lastError, SYNC_ERROR.AUTH),
          like(connectorSyncStates.lastError, `${SYNC_ERROR.AUTH}:%`),
        ),
      ),
    )
    .returning({ id: connectorSyncStates.id });
  return cleared.length;
}

/** `auth`, optionally followed by AADE error numbers (`auth:101`). */
function isAuthError(lastError: string | null): boolean {
  return (
    lastError === SYNC_ERROR.AUTH ||
    !!lastError?.startsWith(`${SYNC_ERROR.AUTH}:`)
  );
}

/** After an `auth` error, scheduled runs retry once in this long. */
export const AUTH_RETRY_MS = 24 * 60 * 60 * 1000;

/**
 * AADE can refuse a good key for a while, so an `auth` error never blocks for
 * good: a manual run always tries, a scheduled or follow-up run tries once
 * every 24 hours (counted from the last write, which is the failed attempt).
 * Saving credentials or one success clears the error.
 */
export function isAuthBlocked(
  state: Pick<SyncState, "lastError" | "updatedAt"> | null,
  trigger: "schedule" | "manual" | "continue",
  now: Date,
): boolean {
  if (trigger === "manual" || !state) return false;
  if (!isAuthError(state.lastError)) return false;
  return now.getTime() - state.updatedAt.getTime() < AUTH_RETRY_MS;
}
