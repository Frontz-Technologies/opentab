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
 * Removes stored files of mail judged not invoices a month after the verdict.
 * Keeps row, hash and name so the file is not imported again. Runs for every
 * org with a due file; a paused mailbox has no other job. Returns the number of
 * files removed.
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
  // Skips a file that fails to delete for the rest of the run, so one bad row
  // never blocks the others; a few failures mean storage is down.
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
