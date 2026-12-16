import { z } from "zod";
import { buildPackage, markPackageFailed } from "@/lib/accountant-package";
import type { BuildResult } from "@/lib/accountant-package";
import { createLogger } from "@/lib/logging";

const log = createLogger("job:build-accountant-package");

// Redis values reach the processor unchecked. Both ids must be UUIDs, and
// every query downstream is scoped by orgId, so a forged payload cannot
// read another org's files or rows.
const payloadSchema = z.object({
  orgId: z.string().uuid(),
  packageId: z.string().uuid(),
});

/**
 * `finalAttempt` is false while the queue still has retries left, so the row
 * stays `building` (and "Build again" stays hidden) until the last attempt
 * has failed.
 */
export async function processBuildAccountantPackage(
  rawPayload: unknown,
  { finalAttempt = true }: { finalAttempt?: boolean } = {},
): Promise<BuildResult> {
  const { orgId, packageId } = payloadSchema.parse(rawPayload);
  try {
    return await buildPackage(orgId, packageId);
  } catch (err) {
    if (!finalAttempt) throw err;
    await markPackageFailed(orgId, packageId).catch((markErr) =>
      log.error("could not mark package failed", {
        packageId,
        errorMessage:
          markErr instanceof Error ? markErr.message : String(markErr),
      }),
    );
    throw err;
  }
}
