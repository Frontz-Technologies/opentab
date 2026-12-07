/** A connector that has read nothing for this long is taken as stopped. */
export const SYNC_STALE_MS = 24 * 60 * 60 * 1000;

export interface SyncRow {
  /** The connector is switched on. A paused one never raises a notice. */
  enabled: boolean;
  /** `last_error` of the sync row, or null. */
  lastError: string | null;
  /** `last_success_at` of the sync row, or null if it never succeeded. */
  lastSuccessAt: Date | null;
  /** When the connector was created, saved or resumed: it then gets a day's grace. */
  since: Date;
}

export type SyncNoticeState = "error" | "stale";

/**
 * What a sync row needs the user to know. `error` when the last run failed;
 * `stale` when nothing has succeeded for a day (this also catches a stopped
 * worker). Null for a paused connector and for a healthy one.
 */
export function syncNoticeState(
  row: SyncRow,
  now: Date = new Date(),
): SyncNoticeState | null {
  if (!row.enabled) return null;
  if (row.lastError) return "error";
  // A save or resume restarts the day, even after an old success.
  const last = row.lastSuccessAt
    ? new Date(Math.max(row.lastSuccessAt.getTime(), row.since.getTime()))
    : row.since;
  return now.getTime() - last.getTime() >= SYNC_STALE_MS ? "stale" : null;
}
