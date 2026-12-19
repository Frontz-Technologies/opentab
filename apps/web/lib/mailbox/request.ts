import "server-only";
import { enqueueMailboxPoll } from "@/lib/jobs";
import { getAccountRow } from "./account";
import { readSyncState } from "./sync-state";

/** "Read now" may start a run at most this often. */
const MIN_GAP_MS = 60 * 1000;

export type RequestPollOutcome = "queued" | "too_soon" | "not_configured";

/**
 * Requests a poll immediately, including after a refused login. Shares the
 * tick's queue id, so a waiting or running run is not doubled; more than one
 * run per minute is refused. Caller has already checked the user's right.
 */
export async function requestMailboxPoll(
  orgId: string,
  now: Date = new Date(),
): Promise<RequestPollOutcome> {
  const row = await getAccountRow(orgId);
  if (!row || !row.enabled) return "not_configured";
  const state = await readSyncState(orgId, row.id);
  const started = state?.lastStartedAt;
  if (started && now.getTime() - started.getTime() < MIN_GAP_MS) {
    return "too_soon";
  }
  await enqueueMailboxPoll(orgId, row.id);
  return "queued";
}
