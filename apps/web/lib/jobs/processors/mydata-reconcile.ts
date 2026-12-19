import { createLogger } from "@/lib/logging";
import { reconcileMydataSchedulers } from "../mydata-schedulers";

const log = createLogger("job:mydata-reconcile");

/**
 * Reconciles myDATA schedulers with saved credentials, so a save made while
 * Redis was down still gets its scheduler; a failed run retries next tick.
 */
export async function processMydataReconcile(): Promise<{
  scheduled: number;
  removed: number;
}> {
  const result = await reconcileMydataSchedulers();
  log.info("reconciled mydata schedulers", { ...result });
  return result;
}
