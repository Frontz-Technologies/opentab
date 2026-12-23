import "server-only";
import type { Db } from "@opentab/db";
import { getAccountRow } from "./account";
import { readSyncState } from "./sync-state";

/** "Read now" may start a run at most this often. */
const MIN_GAP_MS = 60 * 1000;

export type RequestPollOutcome = "queued" | "too_soon" | "not_configured";

/**
 * Decides whether "Read now" may start a run, and for which account. Reads
 * only: the caller queues the job (the queue is outside the database).
 * More than one run per minute is refused. Caller has already checked the
 * user's right.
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
