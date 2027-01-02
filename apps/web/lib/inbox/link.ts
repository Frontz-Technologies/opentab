import { and, eq, isNull } from "drizzle-orm";
import {
  type Document,
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  inboxItems,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_STATUS,
  type InboxItem,
  type InboxItemLinkMethod,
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
import type { SaleFields } from "./identity-sale";
import { raisePaymentDoubt } from "./payment-doubt";
import { isFileStored } from "./item-file";

export type Tx = Db;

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
 * The lock order for writers holding a record and its linked document: the
 * document first, then the record, then any flag. The document delete and the
 * link functions follow it, so no two writers wait on each other. Returns null
 * when the document or record is not in the org.
 */
export async function lockRecordAndTarget(
  tx: Tx,
  orgId: string,
  args: { rowId: string; documentId: string },
): Promise<{ row: InboxItem } | null> {
  if (!(await lockLiveDocument(tx, orgId, args.documentId))) return null;
  const [row] = await tx
    .select()
    .from(inboxItems)
    .where(and(eq(inboxItems.id, args.rowId), eq(inboxItems.orgId, orgId)))
    .for("update");
  return row ? { row } : null;
}

/** True when the row already is linked to this very document: a repeat is not a failure. */
async function linkedTo(
  tx: Tx,
  orgId: string,
  docId: string,
  documentId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ documentId: inboxItems.documentId })
    .from(inboxItems)
    .where(and(eq(inboxItems.id, docId), eq(inboxItems.orgId, orgId)));
  return row?.documentId === documentId;
}

/** Links the record of our own sent document to it, unless it is linked, and closes its number card. */
export async function linkSentRecord(
  db: Db,
  orgId: string,
  inboxItemId: string,
  documentId: string,
): Promise<void> {
  await db
    .update(documentFlags)
    .set({ status: DOCUMENT_FLAG_STATUS.RESOLVED, updatedAt: new Date() })
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, inboxItemId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.NUMBER_CONFLICT),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );
  await db
    .update(inboxItems)
    .set({
      documentId,
      status: INBOX_ITEM_STATUS.MATCHED,
      linkMethod: INBOX_ITEM_LINK_METHOD.MARK,
      toBeSettled: false,
      buildFailure: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.id, inboxItemId),
        isNull(inboxItems.documentId),
      ),
    );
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
    method: InboxItemLinkMethod;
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
    .update(inboxItems)
    .set({
      documentId: id,
      status: INBOX_ITEM_STATUS.MATCHED,
      linkMethod: method,
      buildFailure: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboxItems.id, rowId),
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
      ),
    )
    .returning({ id: inboxItems.id });
  return claimed.length > 0 || (await linkedTo(tx, orgId, rowId, id))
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

/**
 * Links a source row to a bill or supplier credit in the same org and adds the
 * row's stored file as its `original` attachment (once). The bill is locked
 * first, the row is claimed only while UNMATCHED, and a repeat link to this
 * bill counts as linked. False when the bill is out of org, void or deleted, or
 * the row was ignored or taken.
 */
export async function linkDocumentToBill(
  tx: Tx,
  orgId: string,
  doc: Pick<InboxItem, "id" | "fileId">,
  billId: string,
  method: InboxItemLinkMethod,
): Promise<boolean> {
  if (!(await lockBill(tx, orgId, billId))) return false;
  const claimed = await tx
    .update(inboxItems)
    .set({
      documentId: billId,
      status: INBOX_ITEM_STATUS.MATCHED,
      linkMethod: method,
      buildFailure: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboxItems.id, doc.id),
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
      ),
    )
    .returning({ id: inboxItems.id });
  if (claimed.length === 0) {
    if (!(await linkedTo(tx, orgId, doc.id, billId))) {
      return false;
    }
  }
  // A file whose bytes are gone does not stop the link.
  if (await isFileStored(tx, orgId, doc.fileId)) {
    await attachFile(tx, {
      orgId,
      documentId: billId,
      fileId: doc.fileId!,
      provenance: "original",
    });
  }
  await raisePaymentDoubt(tx, orgId, doc.id, billId);
  return true;
}
