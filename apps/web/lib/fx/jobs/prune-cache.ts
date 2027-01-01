import { lt } from "drizzle-orm";
import { inNoOrg } from "@/lib/tenancy";
import type { Db } from "@opentab/db";
import { fxRateCache } from "@opentab/db/schema";
import { createLogger } from "@/lib/logging";

const log = createLogger("fx-prune-cache");

/**
 * Summary returned by `runPruneCache`. `cutoff` is the YYYY-MM-DD date below
 * which rows were deleted; `olderThanDays` is the input echoed back for logs.
 */
export interface PruneResult {
  cutoff: string;
  olderThanDays: number;
}

/**
 * Deletes fx_rate_cache rows older than `olderThanDays`. Idempotent.
 */
export async function runPruneCache(
  olderThanDays: number,
  dbInstance?: Db,
): Promise<PruneResult> {
  const cutoff = new Date(Date.now() - olderThanDays * 86_400_000);
  const cutoffStr = cutoff.toISOString().slice(0, 10);

  await inNoOrg(
    (db) => db.delete(fxRateCache).where(lt(fxRateCache.date, cutoffStr)),
    { base: dbInstance },
  );

  const summary: PruneResult = { cutoff: cutoffStr, olderThanDays };
  log.info("pruned fx_rate_cache", { ...summary });
  return summary;
}
