import { z } from "zod";
import { deleteTempFile } from "@/lib/expenses/file-storage";
import { createLogger } from "@/lib/logging";

const log = createLogger("job:delete-stored-files");

// Keeps a poisoned Redis value from becoming a path-traversal delete: a key stays inside
// the org folder, with no empty, . or .. parts. Any other character is allowed.
function isKeyInOrgFolder(orgId: string, key: string): boolean {
  if (/[\\\u0000-\u001f]/.test(key)) return false;
  const parts = key.split("/");
  return (
    parts.length >= 2 &&
    parts[0] === orgId &&
    parts.every((p) => p !== "" && p !== "." && p !== "..")
  );
}

const deleteStoredFilesPayloadSchema = z
  .object({
    orgId: z.string().min(1),
    ownerId: z.string().min(1),
    filePaths: z.array(z.string().min(1)),
  })
  .refine((p) => p.filePaths.every((fp) => isKeyInOrgFolder(p.orgId, fp)), {
    message: "filePaths must be keys inside the orgId folder",
  });

export async function processDeleteStoredFiles(
  rawPayload: unknown,
  { jobId, finalAttempt }: { jobId?: string; finalAttempt?: boolean } = {},
): Promise<{ deleted: number }> {
  const { orgId, ownerId, filePaths } =
    deleteStoredFilesPayloadSchema.parse(rawPayload);

  let deleted = 0;
  try {
    for (const path of filePaths) {
      await deleteTempFile(path);
      deleted++;
    }
  } catch (err) {
    // No try is left: the objects stay until someone retries this job.
    if (finalAttempt) {
      log.error("delete-stored-files gave up: retry the failed job", {
        jobId,
        orgId,
        ownerId,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
    throw err;
  }
  log.info("delete-stored-files completed", { orgId, ownerId, deleted });
  return { deleted };
}
