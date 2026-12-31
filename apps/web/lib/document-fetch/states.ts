import { and, eq, inArray } from "drizzle-orm";
import {
  inboxItems,
  INBOX_ITEM_PDF_STATE as STATE,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db } from "@/lib/db";
import { isUuid } from "@/lib/inbox";

export interface PdfState {
  documentId: string;
  state: string;
  reason: string | null;
  host: string | null;
}

const LINKED = [INBOX_ITEM_STATUS.MATCHED, INBOX_ITEM_STATUS.CONFIRMED];

/** The PDF state of the record linked to an expense, or null when none was looked at. */
export async function getPdfStateForExpense(
  orgId: string,
  documentId: string,
): Promise<PdfState | null> {
  if (!isUuid(orgId) || !isUuid(documentId)) return null;
  const [row] = await db
    .select({
      documentId: inboxItems.id,
      state: inboxItems.pdfState,
      reason: inboxItems.pdfReason,
      host: inboxItems.pdfHost,
    })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.documentId, documentId),
        inArray(inboxItems.status, LINKED),
      ),
    )
    .limit(1);
  return row && row.state ? { ...row, state: row.state } : null;
}

/**
 * Requeues a failed document (fresh attempt count, due now); an already waiting
 * document counts as success. Returns false for any other state.
 */
export async function retryPdfFetch(
  db: Db,
  orgId: string,
  docId: string,
): Promise<boolean> {
  if (!isUuid(orgId) || !isUuid(docId)) return false;
  const rows = await db
    .update(inboxItems)
    .set({
      pdfState: STATE.PENDING,
      pdfReason: null,
      pdfAttempts: 0,
      pdfNextAttemptAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboxItems.id, docId),
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.pdfState, STATE.FAILED),
        inArray(inboxItems.status, LINKED),
      ),
    )
    .returning({ id: inboxItems.id });
  if (rows.length > 0) return true;

  const [waiting] = await db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.id, docId),
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.pdfState, STATE.PENDING),
        inArray(inboxItems.status, LINKED),
      ),
    );
  return !!waiting;
}
