import { and, eq, isNotNull, isNull, lt, notExists, sql } from "drizzle-orm";
import {
  expenseAttachments,
  inboundDocuments,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { NOT_INVOICE_REASON } from "./staged";

const dueRow = (orgId: string) =>
  and(
    eq(inboundDocuments.orgId, orgId),
    eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
    eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
    eq(inboundDocuments.ignoreReason, NOT_INVOICE_REASON),
    isNull(inboundDocuments.amount),
  );

/**
 * Takes the stored files of mailbox rows judged not to be invoices that
 * arrived before `arrivedBefore`: clears each row's `file_path` (the hash and
 * name stay, so the file is not imported again) and returns the paths for the
 * caller to delete. A row that "Import anyway" brought back, or whose file an
 * expense attachment uses, is left alone. Clearing first means a late "Import
 * anyway" finds no file; a failed delete is undone with `restoreExpiredFile`.
 */
export async function claimExpiredNotInvoiceFiles(
  orgId: string,
  arrivedBefore: Date,
  limit = 50,
): Promise<{ id: string; filePath: string }[]> {
  const found = await db
    .select({ id: inboundDocuments.id, filePath: inboundDocuments.filePath })
    .from(inboundDocuments)
    .where(
      and(
        dueRow(orgId),
        isNotNull(inboundDocuments.filePath),
        lt(inboundDocuments.fetchedAt, arrivedBefore),
        notExists(
          db
            .select({ one: sql`1` })
            .from(expenseAttachments)
            .where(eq(expenseAttachments.filePath, inboundDocuments.filePath)),
        ),
      ),
    )
    .orderBy(inboundDocuments.fetchedAt)
    .limit(Math.min(Math.max(limit, 1), 200));
  const claimed: { id: string; filePath: string }[] = [];
  for (const row of found) {
    if (!row.filePath) continue;
    // Repeats the guards: a row that changed since the read is skipped.
    const [done] = await db
      .update(inboundDocuments)
      .set({ filePath: null, updatedAt: new Date() })
      .where(
        and(
          dueRow(orgId),
          eq(inboundDocuments.orgId, orgId),
          eq(inboundDocuments.id, row.id),
          eq(inboundDocuments.filePath, row.filePath),
        ),
      )
      .returning({ id: inboundDocuments.id });
    if (done) claimed.push({ id: row.id, filePath: row.filePath });
  }
  return claimed;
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
        dueRow(orgId),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.id, id),
        isNull(inboundDocuments.filePath),
      ),
    );
}
