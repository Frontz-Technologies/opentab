import { lt } from "drizzle-orm";
import { db as defaultDb } from "@/lib/db";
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
  dbInstance: Db = defaultDb,
): Promise<PruneResult> {
  return pruneCache(olderThanDays, async (cutoff) => {
    await dbInstance.delete(fxRateCache).where(lt(fxRateCache.date, cutoff));
  });
}

/** Works out the cutoff date and hands it to `prune`; the caller picks the connection. */
export async function pruneCache(
  olderThanDays: number,
  prune: (cutoff: string) => Promise<void>,
): Promise<PruneResult> {
  const cutoff = new Date(Date.now() - olderThanDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
  await prune(cutoff);
  const summary: PruneResult = { cutoff, olderThanDays };
  log.info("pruned fx_rate_cache", { ...summary });
  return summary;
}
