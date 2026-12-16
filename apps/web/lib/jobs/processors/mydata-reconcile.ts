import { createLogger } from "@/lib/logging";
import { reconcileMydataSchedulers } from "../mydata-schedulers";

const log = createLogger("job:mydata-reconcile");

/**
 * Every 15 minutes: puts the myDATA schedulers back in line with the saved
 * credentials, so a save made while Redis was down gets its scheduler without
 * a worker restart. A failure fails the job; the next run is the retry.
 */
export async function processMydataReconcile(): Promise<{
  scheduled: number;
  removed: number;
}> {
  const result = await reconcileMydataSchedulers();
  log.info("reconciled mydata schedulers", { ...result });
  return result;
}
