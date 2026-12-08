import "server-only";
import {
  claimExpiredNotInvoiceFile,
  listOrgsWithExpiredFiles,
  restoreExpiredFile,
} from "@/lib/documents";
import { deleteSourceFile } from "@/lib/expenses";
import { createLogger } from "@/lib/logging";
import { NOT_INVOICE_KEEP_DAYS } from "./limits";

const log = createLogger("job:mailbox-expire");

const DAY_MS = 24 * 60 * 60 * 1000;
/** Files removed per organisation and per run: the next tick does the rest. */
const MAX_FILES_PER_ORG = 50;
const MAX_FAILURES = 3;

/**
 * Removes the stored files of mail judged not to be invoices, a month after
 * the verdict. The row, hash and name stay, so the file is not imported again.
 * One row at a time: claim, delete, and on a failed delete put the path back
 * and move on; the next run tries that file again.
 * It covers every organisation with a due file, not only those with a mailbox
 * that is on: a paused or disconnected mailbox keeps no other job to do it.
 * Returns the number of files removed.
 */
export async function removeExpiredNotInvoiceFiles(
  now: Date = new Date(),
): Promise<number> {
  const before = new Date(now.getTime() - NOT_INVOICE_KEEP_DAYS * DAY_MS);
  let removed = 0;
  for (const orgId of await listOrgsWithExpiredFiles(before)) {
    try {
      removed += await removeForOrg(orgId, before);
    } catch {
      // One organisation's trouble never stops the others.
      log.warn("removing old files failed");
    }
  }
  return removed;
}

async function removeForOrg(orgId: string, before: Date): Promise<number> {
  let removed = 0;
  // A file that cannot be removed is skipped for the rest of the run, so one
  // bad row never holds back the others; a few failures mean the storage is
  // down, and the next run tries again.
  const failed: string[] = [];
  for (let i = 0; i < MAX_FILES_PER_ORG && failed.length < MAX_FAILURES; i++) {
    const claimed = await claimExpiredNotInvoiceFile(orgId, before, failed);
    if (!claimed) break;
    try {
      await deleteSourceFile(orgId, claimed.filePath);
      removed++;
    } catch {
      failed.push(claimed.id);
      await restoreExpiredFile(orgId, claimed.id, claimed.filePath);
      log.warn("removing an old file failed");
    }
  }
  return removed;
}
