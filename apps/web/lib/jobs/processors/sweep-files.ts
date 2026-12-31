import { sweepOrgFiles } from "@/lib/files";
import { createLogger } from "@/lib/logging";
import type { SystemJobContext } from "../define-job";

const log = createLogger("job:sweep-files");

/** Removes unused files, one organisation after the other. */
export async function processSweepFiles({
  system,
  forEachOrg,
}: SystemJobContext): Promise<{ removed: number; expired: number }> {
  const total = { removed: 0, expired: 0 };
  const { failed } = await forEachOrg(
    await system.orgsWithFiles(),
    async (orgId, inOrg) => {
      const done = await sweepOrgFiles(inOrg, orgId);
      total.removed += done.removed;
      total.expired += done.expired;
    },
  );
  log.info("sweep-files completed", { ...total, failed: failed.length });
  return total;
}
