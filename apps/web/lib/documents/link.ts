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
import type { Db } from "@opentab/db";
import { DocumentNotFoundError, lockDocument, type Kind } from "@/lib/books";
import { lockExpense } from "@/lib/expenses";
import type { SaleFields } from "./identity-sale";
import { DOCUMENT_READ_KINDS } from "./read-kinds";

export type Tx = Db;

type LockTarget = { expenseId: string } | { invoiceId: string };

/**
 * The lock order for writers holding a record and its linked target: target
 * (expense or invoice) first, then the record, then any flag. deleteExpense,
 * deleteInvoice and the link functions follow it, so no two writers wait on
 * each other. Returns null when the target or record is not in the org.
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
    | { expenseId: string }
    | { invoiceId: string }
    | { creditNoteId: string }
    | { documentId: string },
): Promise<boolean> {
  const [row] = await tx
    .select({
      documentId: inboundDocuments.documentId,
      expenseId: inboundDocuments.matchedExpenseId,
      invoiceId: inboundDocuments.matchedInvoiceId,
      creditNoteId: inboundDocuments.matchedCreditNoteId,
    })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
    );
  if (!row) return false;
  if ("documentId" in target) return row.documentId === target.documentId;
  if ("expenseId" in target) return row.expenseId === target.expenseId;
  if ("invoiceId" in target) return row.invoiceId === target.invoiceId;
  return row.creditNoteId === target.creditNoteId;
}

/**
 * Links a source row to an expense in the same org, adding the row's stored
 * file as an `original` attachment when the expense lacks it. Claims only an
 * UNMATCHED row (a repeat link to this expense counts as linked); false when
 * the expense is out of org or the row was ignored or linked elsewhere. Records
 * are only linked, never submitted. Takes the expense lock; callers need none.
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
 * Links a source row to a sale in `document`: locks it first (it then is the
 * invoice or credit note as of now, not as of the decision), lets `agrees`
 * re-check it, and claims the row only while UNMATCHED. Null when the id is
 * no live document of the kind: the caller then looks in the old table.
 */
async function linkRowToSaleDocument(
  tx: Tx,
  orgId: string,
  args: {
    kind: Extract<Kind, "invoice" | "credit_note">;
    docId: string;
    id: string;
    method: string;
    agrees?: (sale: SaleFields) => boolean;
  },
): Promise<"linked" | "lost" | "differs" | null> {
  const { kind, docId, id, method, agrees } = args;
  let sale;
  try {
    sale = await lockDocument(tx, orgId, id);
  } catch (e) {
    if (e instanceof DocumentNotFoundError) return null;
    throw e;
  }
  if (sale.kind !== kind || sale.deletedAt) return null;
  if (
    agrees &&
    !agrees({
      number: sale.number,
      contactVatNumber: sale.counterpartyTaxId,
      contactName: sale.counterpartyName,
      issueDate: sale.issueDate,
      currencyCode: sale.currencyCode,
      total: sale.taxInclusiveTotal,
      taxAmount: sale.vatTotal,
      cancelled: sale.status === "void",
    })
  ) {
    return "differs";
  }
  const claimed = await tx
    .update(inboundDocuments)
    .set({
      documentId: id,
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
    (await linkedTo(tx, orgId, docId, { documentId: id }))
    ? "linked"
    : "lost";
}

/**
 * Links a source row to an invoice in the same org; no file attached. Claims
 * the row only while UNMATCHED. Locks the invoice first; `agrees` re-checks it,
 * and a disagreement links nothing and returns "differs".
 */
export async function linkDocumentToInvoice(
  tx: Tx,
  orgId: string,
  docId: string,
  invoiceId: string,
  method: string,
  agrees?: (sale: SaleFields) => boolean,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<"linked" | "lost" | "differs"> {
  if (documentKinds.includes("invoice")) {
    const done = await linkRowToSaleDocument(tx, orgId, {
      kind: "invoice",
      docId,
      id: invoiceId,
      method,
      agrees,
    });
    if (done) return done;
  }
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
 * Links a source row to a credit note in the same org; no file attached. Locks
 * the credit note first, `agrees` re-checks, and claims the row only while
 * UNMATCHED. Returns "lost" when the credit note is out of org or the row was
 * ignored or linked elsewhere; a repeat link returns "linked".
 */
export async function linkDocumentToCreditNote(
  tx: Tx,
  orgId: string,
  docId: string,
  creditNoteId: string,
  method: string,
  agrees?: (sale: SaleFields) => boolean,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<"linked" | "lost" | "differs"> {
  if (documentKinds.includes("credit_note")) {
    const done = await linkRowToSaleDocument(tx, orgId, {
      kind: "credit_note",
      docId,
      id: creditNoteId,
      method,
      agrees,
    });
    if (done) return done;
  }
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
