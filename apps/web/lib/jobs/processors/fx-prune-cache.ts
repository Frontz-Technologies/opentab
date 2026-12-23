import { runPruneCache } from "@/lib/fx";
import type { JobPayload } from "../types";
import { QUEUE } from "../types";

/** The rate cache holds no tenant data: it runs on the app connection. */
export async function processFxPruneCache(
  payload: JobPayload<typeof QUEUE.FX_PRUNE_CACHE>,
): Promise<void> {
  await runPruneCache(payload.olderThanDays);
}
