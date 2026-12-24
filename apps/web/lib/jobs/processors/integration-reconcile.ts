import { createLogger } from "@/lib/logging";
import { reconcileIntegrationSchedulers } from "../integration-schedulers";

const log = createLogger("job:integration-reconcile");

/**
 * Reconciles integration schedulers with saved credentials, so a save made
 * while Redis was down still gets its scheduler; a failed run retries next tick.
 */
export async function processIntegrationReconcile(): Promise<{
  scheduled: number;
  removed: number;
  legacyRemoved: number;
}> {
  const result = await reconcileIntegrationSchedulers();
  log.info("reconciled integration schedulers", { ...result });
  return result;
}
