import { z } from "zod";
import { deleteTempFile } from "@/lib/expenses/file-storage";
import { createLogger } from "@/lib/logging";

const log = createLogger("job:delete-expense-files");

// Rejects payloads that could turn a poisoned Redis value into a path-traversal
// delete. filePaths must stay inside the org folder; no empty, . or .. parts.
// Character set is unrestricted: legacy odd extensions must not block other
// files.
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
