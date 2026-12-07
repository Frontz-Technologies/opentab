import { and, eq, inArray } from "drizzle-orm";
import {
  inboundDocuments,
  INBOUND_DOCUMENT_PDF_STATE as STATE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { isUuid } from "@/lib/documents";

export interface PdfState {
  documentId: string;
  state: string;
  reason: string | null;
  host: string | null;
}

const LINKED = [
  INBOUND_DOCUMENT_STATUS.MATCHED,
  INBOUND_DOCUMENT_STATUS.CONFIRMED,
];

/** The PDF state of the document linked to an expense, or null when none was looked at. */
export async function getPdfStateForExpense(
  orgId: string,
  expenseId: string,
): Promise<PdfState | null> {
  if (!isUuid(orgId) || !isUuid(expenseId)) return null;
  const [row] = await db
    .select({
      documentId: inboundDocuments.id,
      state: inboundDocuments.pdfState,
      reason: inboundDocuments.pdfReason,
      host: inboundDocuments.pdfHost,
    })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.matchedExpenseId, expenseId),
        inArray(inboundDocuments.status, LINKED),
      ),
    )
    .limit(1);
  return row && row.state ? { ...row, state: row.state } : null;
}

/**
 * Puts a `failed` document back in the queue (fresh attempt count, due now).
 * A document that is already waiting (a second tab, or a double click) counts
 * as done: true, nothing changes. Any other state, an unlinked row or another
 * organisation's row changes nothing and gives false.
 */
export async function retryPdfFetch(
  orgId: string,
  docId: string,
): Promise<boolean> {
  if (!isUuid(orgId) || !isUuid(docId)) return false;
  const rows = await db
    .update(inboundDocuments)
    .set({
      pdfState: STATE.PENDING,
      pdfReason: null,
      pdfAttempts: 0,
      pdfNextAttemptAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboundDocuments.id, docId),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.pdfState, STATE.FAILED),
        inArray(inboundDocuments.status, LINKED),
      ),
    )
    .returning({ id: inboundDocuments.id });
  if (rows.length > 0) return true;

  const [waiting] = await db
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, docId),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.pdfState, STATE.PENDING),
        inArray(inboundDocuments.status, LINKED),
      ),
    );
  return !!waiting;
}
