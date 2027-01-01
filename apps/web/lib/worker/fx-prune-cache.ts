import { runPruneCache } from "@/lib/fx";
import { QUEUE, type JobPayload } from "@/lib/jobs";

/** The rate cache holds no tenant data: it runs on the app connection. */
export async function processFxPruneCache(
  payload: JobPayload<typeof QUEUE.FX_PRUNE_CACHE>,
): Promise<void> {
  await runPruneCache(payload.olderThanDays);
}
