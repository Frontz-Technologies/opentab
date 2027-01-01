import { createLogger } from "@/lib/logging";

const log = createLogger("job:purge-proposals");

/** Daily step of the clean-up job: deletes proposals 30 days after their decision or expiry. */
export async function processPurgeProposals(system: {
  purgeProposals(): Promise<number>;
}): Promise<{ deleted: number }> {
  const deleted = await system.purgeProposals();
  log.info("purged proposals", { count: deleted });
  return { deleted };
}
