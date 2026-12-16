import { createLogger } from "@/lib/logging";
import {
  enqueueMydataSync,
  scheduleMydataSync,
  unscheduleMydataSync,
} from "@/lib/jobs";
import { clearAuthError } from "./sync-state";

const log = createLogger("mydata-credentials");

function warn(message: string, orgId: string, err: unknown): void {
  log.warn(message, {
    orgId,
    errorMessage: err instanceof Error ? err.message : String(err),
  });
}

/**
 * Call after myDATA credentials were saved, from every save path. Forgets an
 * `auth` error and schedules the sync. When an error was cleared (the user
 * fixed a bad key) a run is queued at once instead of at the next tick.
 *
 * Never throws and never waits for the queue: Redis or the state table being
 * down must not fail or block a save. The worker's boot reconcile puts a lost
 * scheduler back.
 */
export async function onMydataCredentialsSaved(orgId: string): Promise<void> {
  let cleared = 0;
  try {
    cleared = await clearAuthError(orgId);
  } catch (err) {
    warn("could not clear mydata sync error", orgId, err);
  }
  // Not awaited: with Redis down the queue client can wait for a long time,
  // and the save must not wait with it.
  void queueSync(orgId, cleared > 0);
}

async function queueSync(orgId: string, runNow: boolean): Promise<void> {
  try {
    await scheduleMydataSync(orgId);
    if (runNow) await enqueueMydataSync(orgId, "manual");
  } catch (err) {
    warn("could not schedule mydata sync", orgId, err);
  }
}

/** Call after myDATA credentials were deleted or deactivated. Never throws and never waits for the queue. */
export async function onMydataCredentialsRemoved(orgId: string): Promise<void> {
  void unscheduleMydataSync(orgId).catch((err: unknown) =>
    warn("could not remove mydata scheduler", orgId, err),
  );
}
