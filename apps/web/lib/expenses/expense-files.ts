import { createHash, randomUUID } from "crypto";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import {
  expenseAttachments,
  expenses,
  inboundDocuments,
  invoiceAttachments,
  invoices,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import { isOrgStorageKey } from "@/lib/storage";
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
        | "failed";
      /** With `usedElsewhere`: the other expense that holds the file. */
      expenseId?: string;
    };

const refused = (code: Extract<AddFileResult, { kind: "refused" }>["code"]) =>
  ({ kind: "refused", code }) as const;

type FileTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Two requests can add the same bytes to different expenses, so the lock on
 * one expense is not enough. Hold a lock on org and hash until commit, before
 * checking whether the bytes are used.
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
 * Where the same bytes are already stored for another expense or received
 * document of the org, or null. `expenseId` is set when another expense holds
 * them.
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
 * Adds a file to an expense of `orgId`. The type is read from the bytes, the
 * size is capped, and the same bytes are never stored twice in the org. The
 * file is stored first and the row inserted under the expense lock; a failed
 * insert deletes the stored file again. Changing files does not touch
 * `expense.updated_at`, so a file change never blocks a save of the form.
 * `expenseId` must be a UUID.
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
      if (held.full) return refused("tooMany");
      if (held.same) return refused("alreadyAttached");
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
 * Attaches a file the new expense form stored earlier to the expense it just
 * saved, with the same org-wide claim as `addFileToExpense`. Refused (nothing
 * inserted) when the bytes are used elsewhere; `expenseId` names the expense
 * that holds them.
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
  return Boolean(onExpense || onInvoice || onDocument);
}

/**
 * Removes one file from an expense of `orgId`. The row goes under the expense
 * lock; the bytes are deleted after the commit, only when no other row holds
 * the path, and never under `sources/` (received documents keep their file).
 * Returns false when the expense or the file is not in the org. A second
 * remove of the same file also returns false.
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

  const path = removed.filePath;
  const inSources = path.startsWith(`${orgId}/sources/`);
  if (
    !inSources &&
    isOrgStorageKey(orgId, path) &&
    !(await pathStillUsed(orgId, path))
  ) {
    await deleteBestEffort(path);
  }
  return true;
}
