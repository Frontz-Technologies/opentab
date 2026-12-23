import { pruneCache } from "@/lib/fx";
import type { SystemLookups } from "@/lib/tenancy/system";
import type { JobPayload } from "../types";
import { QUEUE } from "../types";

export async function processFxPruneCache(
  payload: JobPayload<typeof QUEUE.FX_PRUNE_CACHE>,
  system: SystemLookups,
): Promise<void> {
  await pruneCache(payload.olderThanDays, (cutoff) =>
    system.pruneFxRates(cutoff),
  );
}
