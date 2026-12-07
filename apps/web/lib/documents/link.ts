import { and, eq } from "drizzle-orm";
import {
  expenseAttachments,
  expenses,
  inboundDocuments,
  invoices,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Links a source row to an expense of the same org: sets the match columns
 * and, when the row has a stored file the expense does not hold yet, adds it
 * as an `original` attachment. Returns false when the expense is not in the
 * org, and changes nothing then. Records are only linked, never submitted.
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
  const [expense] = await tx
    .select({ id: expenses.id })
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  if (!expense) return false;

  await tx
    .update(inboundDocuments)
    .set({
      matchedExpenseId: expenseId,
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      linkMethod: method,
      updatedAt: new Date(),
    })
    .where(
      and(eq(inboundDocuments.id, doc.id), eq(inboundDocuments.orgId, orgId)),
    );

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

/** Links a source row to an invoice of the same org. No file is attached. */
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

  await tx
    .update(inboundDocuments)
    .set({
      matchedInvoiceId: invoiceId,
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      linkMethod: method,
      updatedAt: new Date(),
    })
    .where(
      and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
    );
  return true;
}
