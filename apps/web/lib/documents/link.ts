import { and, eq } from "drizzle-orm";
import {
  expenseAttachments,
  inboundDocuments,
  invoices,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { lockExpense } from "@/lib/expenses";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** True when the row already is linked to this very target: a repeat is not a failure. */
async function linkedTo(
  tx: Tx,
  orgId: string,
  docId: string,
  target: { expenseId: string } | { invoiceId: string },
): Promise<boolean> {
  const [row] = await tx
    .select({
      expenseId: inboundDocuments.matchedExpenseId,
      invoiceId: inboundDocuments.matchedInvoiceId,
    })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
    );
  if (!row) return false;
  return "expenseId" in target
    ? row.expenseId === target.expenseId
    : row.invoiceId === target.invoiceId;
}

/**
 * Links a source row to an expense of the same org: sets the match columns
 * and, when the row has a stored file the expense does not hold yet, adds it
 * as an `original` attachment. Only a row that is still UNMATCHED is claimed:
 * returns false, and changes nothing, when the expense is not in the org or
 * the row was ignored or linked elsewhere meanwhile. A row that already is
 * linked to this expense counts as linked (a repeat). Records are only linked,
 * never submitted.
 *
 * Takes the expense lock, as does `applySourceTotal`. Every path that links a
 * record (ingest matching, drafting from a record, the flag actions) calls this
 * function inside its transaction, so none of them needs a lock of its own.
 */
export async function linkDocumentToExpense(
  tx: Tx,
  orgId: string,
  doc: Pick<
    InboundDocument,
    "id" | "filePath" | "fileName" | "mimeType" | "fileSize" | "contentSha256"
  >,
  expenseId: string,
  method: string,
): Promise<boolean> {
  // Locked, so an edit of the expense running at the same moment finishes
  // first and a later edit sees the link.
  const expense = await lockExpense(tx, orgId, expenseId);
  if (!expense) return false;

  const claimed = await tx
    .update(inboundDocuments)
    .set({
      matchedExpenseId: expenseId,
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      linkMethod: method,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboundDocuments.id, doc.id),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
      ),
    )
    .returning({ id: inboundDocuments.id });
  if (
    claimed.length === 0 &&
    !(await linkedTo(tx, orgId, doc.id, { expenseId }))
  ) {
    return false;
  }

  if (doc.filePath && doc.contentSha256 && doc.fileName && doc.mimeType) {
    const existing = await tx
      .select({ id: expenseAttachments.id })
      .from(expenseAttachments)
      .where(
        and(
          eq(expenseAttachments.expenseId, expenseId),
          eq(expenseAttachments.fileHash, doc.contentSha256),
        ),
      );
    if (existing.length === 0) {
      await tx.insert(expenseAttachments).values({
        expenseId,
        filePath: doc.filePath,
        fileName: doc.fileName,
        mimeType: doc.mimeType,
        fileSize: doc.fileSize ?? 0,
        fileHash: doc.contentSha256,
        aiStatus: "completed",
        inboundDocumentId: doc.id,
        provenance: "original",
      });
    }
  }
  return true;
}

/**
 * Links a source row to an invoice of the same org. No file is attached. Like
 * the expense link it claims the row only while it is UNMATCHED.
 */
export async function linkDocumentToInvoice(
  tx: Tx,
  orgId: string,
  docId: string,
  invoiceId: string,
  method: string,
): Promise<boolean> {
  const [invoice] = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, orgId)));
  if (!invoice) return false;

  const claimed = await tx
    .update(inboundDocuments)
    .set({
      matchedInvoiceId: invoiceId,
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      linkMethod: method,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboundDocuments.id, docId),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
      ),
    )
    .returning({ id: inboundDocuments.id });
  return (
    claimed.length > 0 || (await linkedTo(tx, orgId, docId, { invoiceId }))
  );
}
