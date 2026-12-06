import { z } from "zod";
import { deleteTempFile } from "@/lib/expenses/file-storage";
import { createLogger } from "@/lib/logging";
import { isOrgStorageKey } from "@/lib/storage";

const log = createLogger("job:delete-expense-files");

// Boundary validation, defence-in-depth. Reject obviously-invalid
// payloads so a poisoned Redis value can't trigger a path-traversal
// delete via a forged filePath. orgId + expenseId are non-empty by
// contract; filePaths must be well-formed keys of the org (every
// storeFile call writes to `<orgId>/expenses/...`).
const deleteExpenseFilesPayloadSchema = z
  .object({
    orgId: z.string().min(1),
    expenseId: z.string().min(1),
    filePaths: z.array(z.string().min(1)),
  })
  .refine((p) => p.filePaths.every((fp) => isOrgStorageKey(p.orgId, fp)), {
    message: "filePaths must be well-formed storage keys of orgId",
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
