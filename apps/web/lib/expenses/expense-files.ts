import { createHash, randomUUID } from "crypto";
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import {
  expenseAttachments,
  expenses,
  files as storedFiles,
  inboundDocuments,
  invoiceAttachments,
  invoices,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import { isOrgStorageKey, StorageLimitError } from "@/lib/storage";
import { checkReceiptFile } from "./file-checks";
import { deleteStoredFile, storeExpenseFile } from "./file-storage";
import { lockExpense } from "./lock-expense";

const log = createLogger("expense-files");

/** Most files one expense can hold. */
export const MAX_EXPENSE_FILES = 10;

export type AddFileResult =
  | { kind: "added"; attachmentId: string }
  | {
      kind: "refused";
      code:
        | "notFound"
        | "empty"
        | "tooLarge"
        | "type"
        | "tooMany"
        | "alreadyAttached"
        | "usedElsewhere"
        | "demoStorage"
        | "failed";
      /** With `usedElsewhere`: the other expense that holds the file. */
      expenseId?: string;
    };

const refused = (code: Extract<AddFileResult, { kind: "refused" }>["code"]) =>
  ({ kind: "refused", code }) as const;

type FileTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Concurrent requests can add the same bytes to different expenses, so lock org
 * and hash until commit, before checking reuse.
 */
async function claimFileHash(tx: FileTx, orgId: string, sha: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`expense-file:${orgId}:${sha}`}, 0))`,
  );
}

/** What the expense already holds: whether it is full, and whether these bytes are on it. */
async function heldFiles(tx: FileTx, expenseId: string, sha: string) {
  const held = await tx
    .select({ hash: expenseAttachments.fileHash })
    .from(expenseAttachments)
    .where(eq(expenseAttachments.expenseId, expenseId));
  return {
    full: held.length >= MAX_EXPENSE_FILES,
    same: held.some((a) => a.hash === sha),
  };
}

/**
 * Returns the other expense or received document holding the bytes, or null.
 * expenseId is set when another expense holds them.
 */
async function usedElsewhere(
  tx: FileTx,
  orgId: string,
  expenseId: string,
  sha: string,
): Promise<{ expenseId?: string } | null> {
  const [onExpense] = await tx
    .select({ expenseId: expenseAttachments.expenseId })
    .from(expenseAttachments)
    .innerJoin(expenses, eq(expenses.id, expenseAttachments.expenseId))
    .where(
      and(
        eq(expenseAttachments.fileHash, sha),
        eq(expenses.orgId, orgId),
        ne(expenses.id, expenseId),
      ),
    )
    .limit(1);
  if (onExpense) return { expenseId: onExpense.expenseId };
  const [onDocument] = await tx
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.contentSha256, sha),
        // A record already linked to this expense holds the same file by design.
        or(
          isNull(inboundDocuments.matchedExpenseId),
          ne(inboundDocuments.matchedExpenseId, expenseId),
        ),
      ),
    )
    .limit(1);
  return onDocument ? {} : null;
}

/**
 * Adds a file to an expense of orgId; type read from bytes, size capped. Bytes
 * are never stored twice in the org; expenseId must be a UUID. Stores the file,
 * inserts under the expense lock, deletes it on failure. File changes skip
 * expense.updated_at, so they never block a form save.
 */
export async function addFileToExpense(
  orgId: string,
  expenseId: string,
  file: { bytes: Buffer; name: string },
): Promise<AddFileResult> {
  const [expense] = await db
    .select({ id: expenses.id })
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  if (!expense) return refused("notFound");

  const check = checkReceiptFile(file.bytes);
  if (!check.ok) return refused(check.code);

  const sha = createHash("sha256").update(file.bytes).digest("hex");
  const attachmentId = randomUUID();
  let key: string;
  try {
    key = await storeExpenseFile(
      orgId,
      expenseId,
      attachmentId,
      file.bytes,
      check.ext,
    );
  } catch (err) {
    if (err instanceof StorageLimitError) return refused("demoStorage");
    log.error("expense file store failed", {
      orgId,
      expenseId,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return refused("failed");
  }

  let outcome: AddFileResult;
  try {
    outcome = await db.transaction(async (tx): Promise<AddFileResult> => {
      if (!(await lockExpense(tx, orgId, expenseId))) {
        return refused("notFound");
      }
      const held = await heldFiles(tx, expenseId, sha);
      if (held.same) return refused("alreadyAttached");
      if (held.full) return refused("tooMany");
      await claimFileHash(tx, orgId, sha);
      const used = await usedElsewhere(tx, orgId, expenseId, sha);
      if (used) return { ...refused("usedElsewhere"), ...used };
      await tx.insert(expenseAttachments).values({
        id: attachmentId,
        expenseId,
        filePath: key,
        // Only the base name: the client path is not stored.
        fileName: (file.name.split(/[\\/]/).pop() || "file").slice(0, 255),
        mimeType: check.mime,
        fileSize: file.bytes.length,
        fileHash: sha,
        aiStatus: "completed",
        provenance: "manual",
      });
      return { kind: "added", attachmentId };
    });
  } catch (err) {
    log.error("expense file insert failed", {
      orgId,
      expenseId,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    outcome = refused("failed");
  }

  if (outcome.kind === "refused") await deleteBestEffort(key);
  return outcome;
}

/**
 * Attaches a file the new expense form stored earlier to the saved expense.
 * Refuses when the bytes are used elsewhere; expenseId names the holder.
 */
export async function attachStoredFile(
  orgId: string,
  expenseId: string,
  row: {
    filePath: string;
    fileName: string;
    mimeType: string;
    fileSize: number;
    fileHash: string;
  },
): Promise<
  | { kind: "added" }
  | { kind: "already" }
  | { kind: "refused"; expenseId?: string }
> {
  return db.transaction(async (tx) => {
    if (!(await lockExpense(tx, orgId, expenseId))) {
      return { kind: "refused" as const };
    }
    await claimFileHash(tx, orgId, row.fileHash);
    const held = await heldFiles(tx, expenseId, row.fileHash);
    if (held.same) return { kind: "already" as const };
    if (held.full) return { kind: "refused" as const };
    const used = await usedElsewhere(tx, orgId, expenseId, row.fileHash);
    if (used) return { kind: "refused" as const, ...used };
    await tx
      .insert(expenseAttachments)
      .values({ expenseId, ...row, aiStatus: "completed" });
    return { kind: "added" as const };
  });
}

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
  const [onInvoice] = await db
    .select({ id: invoiceAttachments.id })
    .from(invoiceAttachments)
    .innerJoin(invoices, eq(invoices.id, invoiceAttachments.invoiceId))
    .where(
      and(eq(invoiceAttachments.filePath, path), eq(invoices.orgId, orgId)),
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
  return Boolean(onExpense || onInvoice || onDocument || onFile);
}

/**
 * Removes one file from an expense of orgId; false if absent or already gone.
 * Deletes the bytes after commit only when no other row holds the path. Never
 * deletes under sources/; received documents keep their file.
 */
export async function removeFileFromExpense(
  orgId: string,
  expenseId: string,
  attachmentId: string,
): Promise<boolean> {
  const removed = await db.transaction(async (tx) => {
    if (!(await lockExpense(tx, orgId, expenseId))) return null;
    const [row] = await tx
      .delete(expenseAttachments)
      .where(
        and(
          eq(expenseAttachments.id, attachmentId),
          eq(expenseAttachments.expenseId, expenseId),
        ),
      )
      .returning({ filePath: expenseAttachments.filePath });
    return row ?? null;
  });
  if (!removed) return false;

  await deleteUnusedFiles(orgId, [removed.filePath]);
  return true;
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
