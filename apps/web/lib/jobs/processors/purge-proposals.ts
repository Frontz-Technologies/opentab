import { createLogger } from "@/lib/logging";
import type { SystemLookups } from "@/lib/tenancy/system";

const log = createLogger("job:purge-proposals");

/** Daily step of the clean-up job: deletes proposals 30 days after their decision or expiry. */
export async function processPurgeProposals(
  system: Pick<SystemLookups, "purgeProposals">,
): Promise<{ deleted: number }> {
  const deleted = await system.purgeProposals();
  log.info("purged proposals", { count: deleted });
  return { deleted };
}
