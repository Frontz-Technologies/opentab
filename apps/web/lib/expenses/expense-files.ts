import { and, asc, eq, inArray } from "drizzle-orm";
import {
  expenseAttachments,
  expenses,
  files as storedFiles,
  inboundDocuments,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import { isOrgStorageKey } from "@/lib/storage";
import { deleteStoredFile } from "./file-storage";

const log = createLogger("expense-files");

async function deleteBestEffort(key: string) {
  try {
    await deleteStoredFile(key);
  } catch (err) {
    log.warn("stored expense file not deleted", {
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  }
}

/** True when another row of the org still points at this path. */
async function pathStillUsed(orgId: string, path: string): Promise<boolean> {
  const [onExpense] = await db
    .select({ id: expenseAttachments.id })
    .from(expenseAttachments)
    .innerJoin(expenses, eq(expenses.id, expenseAttachments.expenseId))
    .where(
      and(eq(expenseAttachments.filePath, path), eq(expenses.orgId, orgId)),
    )
    .limit(1);
  const [onDocument] = await db
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.filePath, path),
      ),
    )
    .limit(1);
  // A file on a document (`file`) is held by the organisation, not by one row.
  const [onFile] = await db
    .select({ id: storedFiles.id })
    .from(storedFiles)
    .where(and(eq(storedFiles.orgId, orgId), eq(storedFiles.storageKey, path)))
    .limit(1);
  return Boolean(onExpense || onDocument || onFile);
}

/**
 * Deletes the stored bytes of each path no other row holds. Never deletes under
 * sources/; received documents keep their file.
 */
export async function deleteUnusedFiles(orgId: string, paths: string[]) {
  for (const path of paths) {
    const inSources = path.startsWith(`${orgId}/sources/`);
    if (
      !inSources &&
      isOrgStorageKey(orgId, path) &&
      !(await pathStillUsed(orgId, path))
    ) {
      await deleteBestEffort(path);
    }
  }
}

/**
 * Moves one expense's files to another in the caller's transaction. Both
 * expenses must already be locked. Files whose bytes the target holds stay
 * behind; paths are returned for deleteUnusedFiles once the caller deletes the
 * expense.
 */
export async function moveFilesToExpense(
  tx: Db,
  fromId: string,
  toId: string,
): Promise<string[]> {
  const mine = await tx
    .select({
      id: expenseAttachments.id,
      path: expenseAttachments.filePath,
      hash: expenseAttachments.fileHash,
    })
    .from(expenseAttachments)
    .where(eq(expenseAttachments.expenseId, fromId))
    .orderBy(asc(expenseAttachments.uploadedAt), asc(expenseAttachments.id));
  const held = await tx
    .select({ hash: expenseAttachments.fileHash })
    .from(expenseAttachments)
    .where(eq(expenseAttachments.expenseId, toId));
  const hashes = new Set(held.map((h) => h.hash));
  const move: string[] = [];
  const left: string[] = [];
  for (const file of mine) {
    if (hashes.has(file.hash)) {
      left.push(file.path);
      continue;
    }
    hashes.add(file.hash);
    move.push(file.id);
  }
  if (move.length > 0) {
    await tx
      .update(expenseAttachments)
      .set({ expenseId: toId })
      .where(inArray(expenseAttachments.id, move));
  }
  return left;
}
