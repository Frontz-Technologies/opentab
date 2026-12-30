import { and, eq } from "drizzle-orm";
import {
  expenseAttachments,
  files,
  type Document,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  attachFile,
  DocumentNotFoundError,
  lockDocument,
  lockBillPayments,
  lockDocuments,
  PURCHASE_KINDS,
  type Kind,
} from "@/lib/books";
import { lockExpense } from "@/lib/expenses";
import type { SaleFields } from "./identity-sale";
import { raisePaymentDoubt } from "./payment-doubt";

export type Tx = Db;

type LockTarget = { expenseId: string } | { documentId: string };

/** Locks a document of the org that is not deleted; false when there is none. */
async function lockLiveDocument(tx: Tx, orgId: string, id: string) {
  try {
    return !(await lockDocument(tx, orgId, id)).deletedAt;
  } catch (e) {
    if (e instanceof DocumentNotFoundError) return false;
    throw e;
  }
}

/**
 * The lock order for writers holding a record and its linked target: target
 * (expense or invoice) first, then the record, then any flag. deleteExpense,
 * the document delete and the link functions follow it, so no two writers wait on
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
  args: { rowId: string; target: { documentId: string } },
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
  } else if (!(await lockLiveDocument(tx, orgId, target.documentId))) {
    return null;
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
  target: LockTarget,
): Promise<boolean> {
  const [row] = await tx
    .select({
      documentId: inboundDocuments.documentId,
      expenseId: inboundDocuments.matchedExpenseId,
    })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
    );
  if (!row) return false;
  if ("documentId" in target) return row.documentId === target.documentId;
  return row.expenseId === target.expenseId;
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
      buildFailure: null,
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
 * Links a source row to an invoice or credit note of the org; no file attached.
 * Locks the document first so `agrees` checks its current values, then claims
 * the row only while UNMATCHED; a repeat link returns "linked". "lost" when the
 * id is no live document of `kind`, or the row was ignored or linked elsewhere.
 */
export async function linkRowToSaleDocument(
  tx: Tx,
  orgId: string,
  args: {
    kind: Extract<Kind, "invoice" | "credit_note">;
    rowId: string;
    documentId: string;
    method: string;
    agrees?: (sale: SaleFields) => boolean;
  },
): Promise<"linked" | "lost" | "differs"> {
  const { kind, rowId, documentId: id, method, agrees } = args;
  let sale;
  try {
    sale = await lockDocument(tx, orgId, id);
  } catch (e) {
    if (e instanceof DocumentNotFoundError) return "lost";
    throw e;
  }
  if (sale.kind !== kind || sale.deletedAt) return "lost";
  if (
    agrees &&
    !agrees({
      number: sale.number,
      contactVatNumber: sale.counterpartyTaxId,
      contactCountry: sale.counterpartyCountry,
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
      buildFailure: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboundDocuments.id, rowId),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
      ),
    )
    .returning({ id: inboundDocuments.id });
  return claimed.length > 0 ||
    (await linkedTo(tx, orgId, rowId, { documentId: id }))
    ? "linked"
    : "lost";
}

/**
 * Locks a bill or supplier credit of the org, its payments first: the order of
 * every bill writer and of undoing a payment, so a fill after this waits on
 * neither. Null when it is not there, not a purchase document, void or deleted.
 */
export async function lockBill(
  tx: Tx,
  orgId: string,
  billId: string,
): Promise<Document | null> {
  await lockBillPayments(tx, orgId, billId);
  try {
    const [bill] = await lockDocuments(tx, orgId, [billId]);
    const live =
      !bill.deletedAt &&
      bill.status !== "void" &&
      PURCHASE_KINDS.includes(bill.kind as (typeof PURCHASE_KINDS)[number]);
    return live ? bill : null;
  } catch (err) {
    if (err instanceof DocumentNotFoundError) return null;
    throw err;
  }
}

/** The `file` row of a stored source file: one per content hash and organisation. */
export async function storedFileId(
  tx: Tx,
  orgId: string,
  doc: Pick<
    InboundDocument,
    "filePath" | "fileName" | "mimeType" | "fileSize" | "contentSha256"
  >,
): Promise<string> {
  await tx
    .insert(files)
    .values({
      orgId,
      storageKey: doc.filePath!,
      sha256: doc.contentSha256!,
      mimeType: doc.mimeType!,
      size: doc.fileSize ?? 0,
      originalName: doc.fileName!,
    })
    .onConflictDoNothing({ target: [files.orgId, files.sha256] });
  const [file] = await tx
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.orgId, orgId), eq(files.sha256, doc.contentSha256!)));
  return file.id;
}

/**
 * Links a source row to a bill or supplier credit in the same org and adds the
 * row's stored file as its `original` attachment (once). The twin of
 * `linkDocumentToExpense`: the bill is locked first, the row is claimed only
 * while UNMATCHED, and a repeat link to this bill counts as linked. False when
 * the bill is out of org, void or deleted, or the row was ignored or taken.
 */
export async function linkDocumentToBill(
  tx: Tx,
  orgId: string,
  doc: Pick<
    InboundDocument,
    "id" | "filePath" | "fileName" | "mimeType" | "fileSize" | "contentSha256"
  >,
  billId: string,
  method: string,
): Promise<boolean> {
  if (!(await lockBill(tx, orgId, billId))) return false;
  const claimed = await tx
    .update(inboundDocuments)
    .set({
      documentId: billId,
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      linkMethod: method,
      buildFailure: null,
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
  if (claimed.length === 0) {
    if (!(await linkedTo(tx, orgId, doc.id, { documentId: billId }))) {
      return false;
    }
  }
  if (doc.filePath && doc.contentSha256 && doc.fileName && doc.mimeType) {
    const fileId = await storedFileId(tx, orgId, doc);
    await attachFile(tx, {
      orgId,
      documentId: billId,
      fileId,
      provenance: "original",
    });
  }
  await raisePaymentDoubt(tx, orgId, doc.id, billId);
  return true;
}
