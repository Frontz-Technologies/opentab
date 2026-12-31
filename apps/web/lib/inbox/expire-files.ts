import {
  and,
  eq,
  isNotNull,
  isNull,
  lt,
  notExists,
  notInArray,
  sql,
} from "drizzle-orm";
import {
  documentAttachments,
  files,
  inboxItems,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { NOT_INVOICE_REASON } from "./staged";

/**
 * Mailbox row ignored as not an invoice, verdict (updated_at) before
 * verdictBefore, and no document attachment using its file.
 */
const expired = (orgId: string, verdictBefore: Date) =>
  and(
    eq(inboxItems.orgId, orgId),
    eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
    eq(inboxItems.status, INBOX_ITEM_STATUS.IGNORED),
    eq(inboxItems.ignoreReason, NOT_INVOICE_REASON),
    isNull(inboxItems.amount),
    isNotNull(inboxItems.filePath),
    lt(inboxItems.updatedAt, verdictBefore),
    notExists(
      db
        .select({ one: sql`1` })
        .from(documentAttachments)
        .innerJoin(
          files,
          and(
            eq(files.orgId, documentAttachments.orgId),
            eq(files.id, documentAttachments.fileId),
          ),
        )
        .where(
          and(
            eq(files.orgId, inboxItems.orgId),
            eq(files.storageKey, inboxItems.filePath),
          ),
        ),
    ),
  );

/**
 * Org IDs with at least one file due for removal. Paused or disconnected
 * mailboxes keep no poll, so retention must not depend on one.
 */
export async function listOrgsWithExpiredFiles(
  verdictBefore: Date,
  limit = 50,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ orgId: inboxItems.orgId })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
        eq(inboxItems.status, INBOX_ITEM_STATUS.IGNORED),
        eq(inboxItems.ignoreReason, NOT_INVOICE_REASON),
        isNull(inboxItems.amount),
        isNotNull(inboxItems.filePath),
        lt(inboxItems.updatedAt, verdictBefore),
      ),
    )
    .limit(Math.min(Math.max(limit, 1), 200));
  return rows.map((r) => r.orgId);
}

/**
 * Claims the stored file of one mailbox row ignored as not an invoice more than
 * a retention period ago (from the verdict, not arrival). Clears file_path
 * first so a late "Import anyway" finds no file; one row at a time so a crash
 * strands one file. Returns the row and path for the caller to delete, or null;
 * restoreExpiredFile undoes a failed delete. The hash and name stay, so the
 * file is not imported again. Rows brought back by "Import anyway", or whose
 * file an attachment uses, are left alone.
 */
export async function claimExpiredNotInvoiceFile(
  orgId: string,
  verdictBefore: Date,
  /** Rows to pass over, for example ones whose delete just failed. */
  skipIds: readonly string[] = [],
): Promise<{ id: string; filePath: string } | null> {
  const [found] = await db
    .select({ id: inboxItems.id, filePath: inboxItems.filePath })
    .from(inboxItems)
    .where(
      and(
        expired(orgId, verdictBefore),
        skipIds.length > 0
          ? notInArray(inboxItems.id, [...skipIds])
          : undefined,
      ),
    )
    .orderBy(inboxItems.updatedAt)
    .limit(1);
  if (!found?.filePath) return null;
  // Repeats the guards: a row that changed since the read is left alone. The
  // verdict time is not touched, so a restored row keeps its place.
  const [done] = await db
    .update(inboxItems)
    .set({ filePath: null })
    .where(
      and(
        expired(orgId, verdictBefore),
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.id, found.id),
        eq(inboxItems.filePath, found.filePath),
      ),
    )
    .returning({ id: inboxItems.id });
  return done ? { id: found.id, filePath: found.filePath } : null;
}

/** Puts a cleared path back after its file could not be deleted. */
export async function restoreExpiredFile(
  orgId: string,
  id: string,
  filePath: string,
): Promise<void> {
  await db
    .update(inboxItems)
    .set({ filePath })
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
        eq(inboxItems.status, INBOX_ITEM_STATUS.IGNORED),
        eq(inboxItems.id, id),
        isNull(inboxItems.filePath),
      ),
    );
}
