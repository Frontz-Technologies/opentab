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
  expenseAttachments,
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { NOT_INVOICE_REASON } from "./staged";

/**
 * A mailbox row the model judged not to be an invoice, whose file is still
 * stored, with the verdict (`updated_at`, set when it was ignored) before
 * `verdictBefore`, and whose file no expense attachment uses.
 */
const expired = (orgId: string, verdictBefore: Date) =>
  and(
    eq(inboundDocuments.orgId, orgId),
    eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
    eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
    eq(inboundDocuments.ignoreReason, NOT_INVOICE_REASON),
    isNull(inboundDocuments.amount),
    isNotNull(inboundDocuments.filePath),
    lt(inboundDocuments.updatedAt, verdictBefore),
    notExists(
      db
        .select({ one: sql`1` })
        .from(expenseAttachments)
        .where(eq(expenseAttachments.filePath, inboundDocuments.filePath)),
    ),
  );

/**
 * Organisations that have at least one file due for removal, whatever the
 * state of their mailbox. A paused or disconnected mailbox keeps no poll, so
 * the retention cannot depend on one.
 */
export async function listOrgsWithExpiredFiles(
  verdictBefore: Date,
  limit = 50,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ orgId: inboundDocuments.orgId })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
        eq(inboundDocuments.ignoreReason, NOT_INVOICE_REASON),
        isNull(inboundDocuments.amount),
        isNotNull(inboundDocuments.filePath),
        lt(inboundDocuments.updatedAt, verdictBefore),
      ),
    )
    .limit(Math.min(Math.max(limit, 1), 200));
  return rows.map((r) => r.orgId);
}

/**
 * Takes the stored file of ONE mailbox row judged not to be an invoice more
 * than a retention period ago (counted from the verdict, not from arrival):
 * clears its `file_path` (the hash and name stay, so the file is not imported
 * again) and returns the row and the path for the caller to delete. Null when
 * nothing is due. A row that "Import anyway" brought back, or whose file an
 * expense attachment uses, is left alone. One row at a time, so a crash
 * between the clear and the delete can strand one file at most. Clearing
 * first means a late "Import anyway" finds no file; a failed delete is undone
 * with `restoreExpiredFile`.
 */
export async function claimExpiredNotInvoiceFile(
  orgId: string,
  verdictBefore: Date,
  /** Rows to pass over, for example ones whose delete just failed. */
  skipIds: readonly string[] = [],
): Promise<{ id: string; filePath: string } | null> {
  const [found] = await db
    .select({ id: inboundDocuments.id, filePath: inboundDocuments.filePath })
    .from(inboundDocuments)
    .where(
      and(
        expired(orgId, verdictBefore),
        skipIds.length > 0
          ? notInArray(inboundDocuments.id, [...skipIds])
          : undefined,
      ),
    )
    .orderBy(inboundDocuments.updatedAt)
    .limit(1);
  if (!found?.filePath) return null;
  // Repeats the guards: a row that changed since the read is left alone. The
  // verdict time is not touched, so a restored row keeps its place.
  const [done] = await db
    .update(inboundDocuments)
    .set({ filePath: null })
    .where(
      and(
        expired(orgId, verdictBefore),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.id, found.id),
        eq(inboundDocuments.filePath, found.filePath),
      ),
    )
    .returning({ id: inboundDocuments.id });
  return done ? { id: found.id, filePath: found.filePath } : null;
}

/** Puts a cleared path back after its file could not be deleted. */
export async function restoreExpiredFile(
  orgId: string,
  id: string,
  filePath: string,
): Promise<void> {
  await db
    .update(inboundDocuments)
    .set({ filePath })
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
        eq(inboundDocuments.id, id),
        isNull(inboundDocuments.filePath),
      ),
    );
}
