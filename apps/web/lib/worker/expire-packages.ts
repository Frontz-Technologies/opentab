import {
  expireOrgPackages,
  sweepOrgPackageTempFiles,
} from "@/lib/accountant-package";
import type { ExpireResult } from "@/lib/accountant-package";
import type { SystemJobContext } from "@/lib/jobs";
import { createLogger } from "@/lib/logging";

const log = createLogger("job:expire-packages");

/**
 * Daily, one organisation after the other: deletes the ZIPs of accountant
 * packages past their end date, then the temp files of killed package builds.
 */
export async function processExpirePackages({
  system,
  forEachOrg,
}: Pick<SystemJobContext, "system" | "forEachOrg">): Promise<ExpireResult> {
  const orgIds = await system.orgsWithPackages();
  const result: ExpireResult = { expired: 0, failed: 0 };
  await forEachOrg(orgIds, async (orgId, inOrg) => {
    const done = await expireOrgPackages(inOrg, orgId);
    result.expired += done.expired;
    result.failed += done.failed;
  });
  log.info("expired accountant packages", { ...result });

  let removed = 0;
  await forEachOrg(orgIds, async (orgId, inOrg) => {
    removed += await sweepOrgPackageTempFiles(inOrg, orgId);
  });
  log.info("removed stray package temp files", { removed });
  return result;
}
