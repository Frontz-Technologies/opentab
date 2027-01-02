import "server-only";
import type { Db } from "@opentab/db";
import { getAccountRow } from "./account";
import { readSyncState } from "./sync-state";

/** "Read now" may start a run at most this often. */
const MIN_GAP_MS = 60 * 1000;

/**
 * Reads only: the caller queues the job and has checked the user's right. One
 * run per minute.
 */
export async function planMailboxPoll(
  db: Db,
  orgId: string,
  now: Date,
): Promise<
  | { outcome: "queued"; accountId: string }
  | { outcome: "too_soon" | "not_configured" }
> {
  const row = await getAccountRow(orgId, db);
  if (!row || !row.enabled) return { outcome: "not_configured" };
  const state = await readSyncState(orgId, row.id, db);
  const started = state?.lastStartedAt;
  if (started && now.getTime() - started.getTime() < MIN_GAP_MS) {
    return { outcome: "too_soon" };
  }
  return { outcome: "queued", accountId: row.id };
}
