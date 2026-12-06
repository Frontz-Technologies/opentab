import { z } from "zod";
import { deleteTempFile } from "@/lib/expenses/file-storage";
import { createLogger } from "@/lib/logging";

const log = createLogger("job:delete-expense-files");

// Boundary validation, defence-in-depth. Reject obviously-invalid
// payloads so a poisoned Redis value can't trigger a path-traversal
// delete via a forged filePath. orgId + expenseId are non-empty by
// contract; filePaths must sit inside the org folder with no empty, `.`
// or `..` part. The character set is not restricted here: older uploads
// can have an odd extension taken from the client file name, and one of
// them must not stop the other files of the job from being deleted.
function isKeyInOrgFolder(orgId: string, key: string): boolean {
  if (/[\\\u0000-\u001f]/.test(key)) return false;
  const parts = key.split("/");
  return (
    parts.length >= 2 &&
    parts[0] === orgId &&
    parts.every((p) => p !== "" && p !== "." && p !== "..")
  );
}

const deleteExpenseFilesPayloadSchema = z
  .object({
    orgId: z.string().min(1),
    expenseId: z.string().min(1),
    filePaths: z.array(z.string().min(1)),
  })
  .refine((p) => p.filePaths.every((fp) => isKeyInOrgFolder(p.orgId, fp)), {
    message: "filePaths must be keys inside the orgId folder",
  });

export async function processDeleteExpenseFiles(
  rawPayload: unknown,
): Promise<{ deleted: number }> {
  const { orgId, expenseId, filePaths } =
    deleteExpenseFilesPayloadSchema.parse(rawPayload);

  let deleted = 0;
  for (const path of filePaths) {
    // Source files are shared (keyed by content hash) and must outlive
    // any expense that references them.
    if (path.startsWith(`${orgId}/sources/`)) {
      log.info("skipping source file", { orgId, expenseId });
      continue;
    }
    await deleteTempFile(path);
    deleted++;
  }
  log.info("delete-expense-files completed", { orgId, expenseId, deleted });
  return { deleted };
}
