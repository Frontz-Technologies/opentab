import { createLogger } from "@/lib/logging";
import type { SystemLookups } from "@/lib/tenancy/system";

const log = createLogger("job:purge-idempotency-keys");

/** Daily step of the clean-up job: deletes idempotency keys older than 24 hours. */
export async function processPurgeIdempotencyKeys(
  system: Pick<SystemLookups, "purgeIdempotencyKeys">,
): Promise<{ deleted: number }> {
  const deleted = await system.purgeIdempotencyKeys();
  log.info("purged idempotency keys", { count: deleted });
  return { deleted };
}
