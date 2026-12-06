import { expirePackages } from "@/lib/accountant-package";
import type { ExpireResult } from "@/lib/accountant-package";
import { createLogger } from "@/lib/logging";

const log = createLogger("job:expire-packages");

/** Daily: deletes the ZIPs of accountant packages that are past their end date. */
export async function processExpirePackages(): Promise<ExpireResult> {
  const result = await expirePackages();
  log.info("expired accountant packages", { ...result });
  return result;
}
