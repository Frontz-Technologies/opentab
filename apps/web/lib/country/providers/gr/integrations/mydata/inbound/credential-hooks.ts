import { createLogger } from "@/lib/logging";
import {
  enqueueIntegrationSync,
  scheduleIntegrationSync,
  unscheduleIntegrationSync,
} from "@/lib/jobs";
import { MYDATA_SYNC_EVERY_MS } from "./sync-interval";
import { clearAuthError } from "./sync-state";

const log = createLogger("mydata-credentials");

function warn(message: string, orgId: string, err: unknown): void {
  log.warn(message, {
    orgId,
    errorMessage: err instanceof Error ? err.message : String(err),
  });
}

/**
 * Call after every myDATA credential save: clears an auth error and schedules
 * the sync, queuing a run at once when an error was cleared. Never throws or
 * awaits the queue, so Redis down cannot fail a save; a lost scheduler returns
 * at the worker's 15 minute reconcile or boot.
 */
export async function onMydataCredentialsSaved(orgId: string): Promise<void> {
  let cleared = 0;
  try {
    cleared = await clearAuthError(orgId);
  } catch (err) {
    warn("could not clear mydata sync error", orgId, err);
  }
  // Not awaited: the save does not wait for the queue. With Redis down this
  // fails within the queue deadline and the reconcile job heals it later.
  void queueSync(orgId, cleared > 0);
}

async function queueSync(orgId: string, runNow: boolean): Promise<void> {
  try {
    await scheduleIntegrationSync("mydata", orgId, MYDATA_SYNC_EVERY_MS);
    if (runNow) await enqueueIntegrationSync("mydata", orgId, "manual");
  } catch (err) {
    warn("could not schedule mydata sync", orgId, err);
  }
}

/** Call after myDATA credentials were deleted or deactivated. Never throws and never waits for the queue. */
export async function onMydataCredentialsRemoved(orgId: string): Promise<void> {
  void unscheduleIntegrationSync("mydata", orgId).catch((err: unknown) =>
    warn("could not remove mydata scheduler", orgId, err),
  );
}
