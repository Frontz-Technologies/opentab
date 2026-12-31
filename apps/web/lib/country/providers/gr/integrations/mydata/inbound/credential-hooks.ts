import { createLogger } from "@/lib/logging";
import {
  enqueueIntegrationSync,
  scheduleIntegrationSync,
  unscheduleIntegrationSync,
} from "@/lib/jobs";
import { MYDATA_SYNC_EVERY_MS } from "./sync-interval";

const log = createLogger("mydata-credentials");

function warn(message: string, orgId: string, err: unknown): void {
  log.warn(message, {
    orgId,
    errorMessage: err instanceof Error ? err.message : String(err),
  });
}

/**
 * Call after a myDATA credential save committed: schedules the sync, and queues
 * a run at once when `runNow`. Never throws or awaits the queue; a lost
 * scheduler returns at the worker's 15 minute reconcile or boot.
 */
export async function onMydataCredentialsSaved(
  orgId: string,
  runNow: boolean,
): Promise<void> {
  // Not awaited: the save does not wait for the queue. With Redis down this
  // fails within the queue deadline and the reconcile job heals it later.
  void queueSync(orgId, runNow);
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
