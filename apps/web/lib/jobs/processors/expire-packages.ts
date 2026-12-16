import {
  expirePackages,
  sweepStrayPackageTempFiles,
} from "@/lib/accountant-package";
import type { ExpireResult } from "@/lib/accountant-package";
import { createLogger } from "@/lib/logging";

const log = createLogger("job:expire-packages");

/**
 * Daily: deletes the ZIPs of accountant packages that are past their end
 * date, then the temp files that killed package builds left behind.
 */
export async function processExpirePackages(): Promise<ExpireResult> {
  const result = await expirePackages();
  log.info("expired accountant packages", { ...result });
  try {
    const removed = await sweepStrayPackageTempFiles();
    log.info("removed stray package temp files", { removed });
  } catch (err) {
    // The expiry above is done; the sweep runs again tomorrow.
    log.error("could not sweep package temp files", {
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  }
  return result;
}
