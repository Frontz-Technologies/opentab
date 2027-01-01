import { z } from "zod";
import { UnrecoverableError } from "bullmq";
import { StorageLimitError } from "@/lib/storage";
import { buildPackage, markPackageFailed } from "@/lib/accountant-package";
import type { BuildResult } from "@/lib/accountant-package";
import { createLogger } from "@/lib/logging";
import { inOrg } from "@/lib/tenancy";

const log = createLogger("job:build-accountant-package");

// Redis payloads arrive unchecked: both ids must be UUIDs, and every query is
// scoped by orgId, so a forged payload cannot cross orgs.
const payloadSchema = z.object({
  orgId: z.string().uuid(),
  packageId: z.string().uuid(),
});

/**
 * finalAttempt is false while queue retries remain, so the row stays building
 * and "Build again" stays hidden until the last attempt fails.
 */
export async function processBuildAccountantPackage(
  rawPayload: unknown,
  { finalAttempt = true }: { finalAttempt?: boolean } = {},
): Promise<BuildResult> {
  const { orgId, packageId } = payloadSchema.parse(rawPayload);
  const markFailed = () =>
    inOrg({ orgId }, (db) => markPackageFailed(orgId, packageId, db));
  try {
    return await buildPackage(orgId, packageId);
  } catch (err) {
    // A demo organisation with no room left: a retry cannot help, so the
    // package fails now and the job ends without retries.
    if (err instanceof StorageLimitError) {
      await markFailed().catch(() => undefined);
      throw new UnrecoverableError("storage_limit");
    }
    if (!finalAttempt) throw err;
    await markFailed().catch((markErr) =>
      log.error("could not mark package failed", {
        packageId,
        errorMessage:
          markErr instanceof Error ? markErr.message : String(markErr),
      }),
    );
    throw err;
  }
}
