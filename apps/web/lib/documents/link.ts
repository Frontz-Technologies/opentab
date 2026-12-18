import { and, eq } from "drizzle-orm";
import {
  CREDIT_NOTE_STATUS,
  creditNotes,
  expenseAttachments,
  inboundDocuments,
  invoices,
  INVOICE_STATUS,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { lockExpense } from "@/lib/expenses";
import type { SaleFields } from "./identity-sale";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type LockTarget = { expenseId: string } | { invoiceId: string };

/**
 * The one lock order for a writer that holds a record and the document it is
 * linked to: the target (expense or invoice) first, then the record, and any
 * flag after both. `deleteExpense`, `deleteInvoice` and the link functions
 * take them in this order too, so no two writers wait on each other. Returns
 * null when the target or the record is not in the org.
 */
export async function lockRecordAndTarget(
  tx: Tx,
  orgId: string,
  args: { rowId: string; target: { expenseId: string } },
): Promise<{
  row: InboundDocument;
  expense: NonNullable<Awaited<ReturnType<typeof lockExpense>>>;
} | null>;
export async function lockRecordAndTarget(
  tx: Tx,
  orgId: string,
  args: { rowId: string; target: { invoiceId: string } },
): Promise<{ row: InboundDocument } | null>;
export async function lockRecordAndTarget(
  tx: Tx,
  orgId: string,
  args: { rowId: string; target: LockTarget },
): Promise<{ row: InboundDocument; expense?: unknown } | null> {
  const { rowId, target } = args;
  let expense: unknown;
  if ("expenseId" in target) {
    expense = await lockExpense(tx, orgId, target.expenseId);
    if (!expense) return null;
  } else {
    const [invoice] = await tx
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(eq(invoices.id, target.invoiceId), eq(invoices.orgId, orgId)))
      .for("update");
    if (!invoice) return null;
  }
  const [row] = await tx
    .select()
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, rowId), eq(inboundDocuments.orgId, orgId)),
    )
    .for("update");
  return row ? { row, expense } : null;
}

/** True when the row already is linked to this very target: a repeat is not a failure. */
async function linkedTo(
  tx: Tx,
  orgId: string,
  docId: string,
  target:
    { expenseId: string } | { invoiceId: string } | { creditNoteId: string },
): Promise<boolean> {
  const [row] = await tx
    .select({
      expenseId: inboundDocuments.matchedExpenseId,
      invoiceId: inboundDocuments.matchedInvoiceId,
      creditNoteId: inboundDocuments.matchedCreditNoteId,
    })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
    );
  if (!row) return false;
  if ("expenseId" in target) return row.expenseId === target.expenseId;
  if ("invoiceId" in target) return row.invoiceId === target.invoiceId;
  return row.creditNoteId === target.creditNoteId;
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
 * Takes the expense lock, as does `overwriteWithSourceLines`. Every path that links a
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
 * the expense link it claims the row only while it is UNMATCHED. The invoice is
 * locked first; `agrees` re-checks it under the lock, and a
 * disagreement links nothing and returns `"differs"`.
 */
export async function linkDocumentToInvoice(
  tx: Tx,
  orgId: string,
  docId: string,
  invoiceId: string,
  method: string,
  agrees?: (sale: SaleFields) => boolean,
): Promise<"linked" | "lost" | "differs"> {
  const [invoice] = await tx
    .select({
      number: invoices.invoiceNumber,
      contactVatNumber: invoices.contactVatNumber,
      contactName: invoices.contactName,
      issueDate: invoices.issueDate,
      currencyCode: invoices.currencyCode,
      total: invoices.total,
      taxAmount: invoices.taxAmount,
      status: invoices.status,
    })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, orgId)))
    .for("update");
  if (!invoice) return "lost";
  const cancelled = invoice.status === INVOICE_STATUS.CANCELLED;
  if (agrees && !agrees({ ...invoice, cancelled })) return "differs";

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
  return claimed.length > 0 || (await linkedTo(tx, orgId, docId, { invoiceId }))
    ? "linked"
    : "lost";
}

/**
 * Links a source row to a credit note of the same org. No file is attached.
 * Like the invoice link it locks the credit note first, lets `agrees` check
 * it again, and claims the row only while it is UNMATCHED. Returns `"lost"`,
 * changing nothing, when the credit note is not in the org or the row was
 * ignored or linked elsewhere; linking again to the same credit note is
 * `"linked"`.
 */
export async function linkDocumentToCreditNote(
  tx: Tx,
  orgId: string,
  docId: string,
  creditNoteId: string,
  method: string,
  agrees?: (sale: SaleFields) => boolean,
): Promise<"linked" | "lost" | "differs"> {
  const [creditNote] = await tx
    .select({
      number: creditNotes.creditNoteNumber,
      contactVatNumber: creditNotes.contactVatNumber,
      contactName: creditNotes.contactName,
      issueDate: creditNotes.issueDate,
      currencyCode: creditNotes.currencyCode,
      total: creditNotes.total,
      taxAmount: creditNotes.taxAmount,
      status: creditNotes.status,
    })
    .from(creditNotes)
    .where(and(eq(creditNotes.id, creditNoteId), eq(creditNotes.orgId, orgId)))
    .for("update");
  if (!creditNote) return "lost";
  const cancelled = creditNote.status === CREDIT_NOTE_STATUS.CANCELLED;
  if (agrees && !agrees({ ...creditNote, cancelled })) return "differs";

  const claimed = await tx
    .update(inboundDocuments)
    .set({
      matchedCreditNoteId: creditNoteId,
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
  return claimed.length > 0 ||
    (await linkedTo(tx, orgId, docId, { creditNoteId }))
    ? "linked"
    : "lost";
}
