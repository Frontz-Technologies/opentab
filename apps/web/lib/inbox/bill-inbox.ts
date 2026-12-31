import { and, eq, isNotNull, isNull, or } from "drizzle-orm";
import {
  documentFlags,
  documents,
  files,
  inboxItems,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
  type InboxItem,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  assertFileFree,
  attachFile,
  createBill,
  createSale,
  FileGoneError,
  FileInUseError,
  hasSupplier,
  InvalidContentError,
  Money,
  type NewDocument,
  withContactCountry,
} from "@/lib/books";
import { billHeldBy } from "./bill-draft";
import { identityFromFields } from "./identity";
import { isUuid } from "./ids";
import { linkDocumentToBill, lockBill } from "./link";
import {
  isFileStored,
  itemFileJoin,
  selectItemsWithFile,
  type InboxItemWithFile,
} from "./item-file";
import { takeOrgTurn } from "./lock";
import { savedPaidProof, savedPaymentQuote, savedTotal } from "./incomplete";
import { reconcileDocument } from "./reconcile";
import { NOT_INVOICE_REASON } from "./staged";

import { isCredit } from "./document-kind";

export interface InboxBillInput {
  /** The bill as the person typed it. */
  document: NewDocument;
  paidOn?: string;
  /** The total the person typed, gross. */
  total: string;
  /** One per form: the answer to a repeated save. */
  attemptId: string;
  /** The person saw the matching bill and books this one anyway. */
  isNew?: boolean;
  /** A supplier credit: the bill it lowers. */
  credits?: { toDocumentId: string; amount?: string }[];
}

export type InboxBillResult =
  | { kind: "saved"; id: string }
  /** A bill looks like this purchase, or (`own`) already stands on this item. */
  | { kind: "booked"; id: string; own?: true }
  | { kind: "not_found" }
  /** A credit note: only a supplier credit takes it. */
  | { kind: "credit_note" }
  /** The record changed while its bill was being planned. */
  | { kind: "changed" }
  /** The stored file is gone: it has to be uploaded again. */
  | { kind: "file_gone" };

/** The item was taken while its bill was being written. */
class ItemTaken extends Error {}

/** `isOpen` with no document yet, as a condition. */
const openItem = () =>
  and(
    isNull(inboxItems.documentId),
    or(
      eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
      and(
        eq(inboxItems.status, INBOX_ITEM_STATUS.IGNORED),
        eq(inboxItems.ignoreReason, NOT_INVOICE_REASON),
      ),
    ),
  );

/** Takes the item for a write: still open, and unmatched from now on. */
async function takeItem(tx: Db, orgId: string, rowId: string): Promise<void> {
  const taken = await tx
    .update(inboxItems)
    .set({ status: INBOX_ITEM_STATUS.UNMATCHED, ignoreReason: null })
    .where(
      and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, rowId), openItem()),
    )
    .returning({ id: inboxItems.id });
  if (taken.length === 0) throw new ItemTaken();
  await tx
    .update(documentFlags)
    .set({ status: DOCUMENT_FLAG_STATUS.RESOLVED })
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, rowId),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );
}

/** Waiting for a person: unmatched, or set aside as no invoice. */
const isOpen = (row: InboxItem) =>
  row.status === INBOX_ITEM_STATUS.UNMATCHED ||
  (row.status === INBOX_ITEM_STATUS.IGNORED &&
    row.ignoreReason === NOT_INVOICE_REASON);

export async function matchingBill(
  db: Db,
  orgId: string,
  rowId: string,
  input: Pick<InboxBillInput, "document" | "total">,
) {
  const { document, total } = input;
  // A contact's country, where the document states none.
  const party = await withContactCountry(db, orgId, document.kind, document);
  const decision = await reconcileDocument(db, orgId, {
    // The item itself is not a waiting record of this purchase.
    rowId,
    ...identityFromFields(
      {
        direction: "purchase",
        docType:
          document.kind === "supplier_credit" ? "credit_note" : "invoice",
        partyTaxId: document.counterpartyTaxId,
        partyCountry: party.counterpartyCountry,
        partyName: document.counterpartyName,
        number: document.number,
        issueDate: document.issueDate,
        currency: document.currencyCode,
        amount: total,
      },
      null,
    ),
  });
  // Without a number a match is only a suggestion; a person still sees it first.
  if (decision.kind === "new") {
    return decision.suggestion?.expenseId ?? null;
  }
  const targets =
    decision.kind === "link" ? [decision.target] : decision.candidates;
  const found = targets.find((t) => t.type === "expense");
  return found?.type === "expense" ? found.id : null;
}

/** Books, links and attaches in one transaction; a refusal leaves the item as it was. */
async function write(
  db: Db,
  orgId: string,
  row: InboxItemWithFile,
  input: InboxBillInput,
  key: string,
): Promise<InboxBillResult> {
  return db.transaction(async (tx) => {
    const fileId = row.fileId!;
    const made =
      input.document.kind === "supplier_credit"
        ? await createSale(tx, {
            document: { ...input.document, importIdempotencyKey: key },
            credits: input.credits,
            issue: false,
            now: new Date(),
          })
        : await createBill(tx, {
            document: input.document,
            paidOn: input.paidOn,
            fileId,
            importIdempotencyKey: key,
          });
    await assertFileFree(tx, { orgId, documentId: made.id, fileId });
    const [bill] = await tx
      .select({ total: documents.payableTotal })
      .from(documents)
      .where(and(eq(documents.orgId, orgId), eq(documents.id, made.id)));
    if (!new Money(bill.total).gt(0)) {
      throw new InvalidContentError(
        "empty_document",
        "A bill from a file needs a total above 0",
      );
    }
    await takeItem(tx, orgId, row.id);
    const method = INBOX_ITEM_LINK_METHOD.ENTERED;
    if (!(await linkDocumentToBill(tx, orgId, row, made.id, method))) {
      throw new ItemTaken();
    }
    return { kind: "saved", id: made.id };
  });
}

async function rowOfItem(db: Db, orgId: string, rowId: string) {
  const [row] = await selectItemsWithFile(db).where(
    and(eq(inboxItems.id, rowId), eq(inboxItems.orgId, orgId)),
  );
  return row;
}

/** The answer when the file was removed or taken between the check and the write. */
function fileRefusal(e: unknown): InboxBillResult | null {
  if (e instanceof FileGoneError) return { kind: "file_gone" };
  if (e instanceof FileInUseError) return { kind: "booked", id: e.documentId };
  return null;
}

async function saveLocked(
  db: Db,
  orgId: string,
  rowId: string,
  input: InboxBillInput,
): Promise<InboxBillResult> {
  const key = `inbox:${input.attemptId}`;
  // Before the item is checked as open: a person's own second save is answered.
  const held = await billHeldBy(db, orgId, key);
  if (held) {
    return held.gone ? { kind: "not_found" } : { kind: "saved", id: held.id };
  }
  const read = () => rowOfItem(db, orgId, rowId);
  const row = await read();
  if (!row) return { kind: "not_found" };
  if (row.documentId) return { kind: "booked", id: row.documentId, own: true };
  if (!isOpen(row)) return { kind: "not_found" };
  // The kinds agree: a credit note is never a cost, and nothing else a credit.
  const note = isCredit(row.kind);
  if (note !== (input.document.kind === "supplier_credit")) {
    return { kind: note ? "credit_note" : "not_found" };
  }
  if (!row.storageKey) return { kind: "file_gone" };
  const match = input.isNew
    ? null
    : await matchingBill(db, orgId, row.id, input);
  if (match) return { kind: "booked", id: match };
  return write(db, orgId, row, input, key).catch(
    async (e: unknown): Promise<InboxBillResult> => {
      const refused = fileRefusal(e);
      if (refused) return refused;
      if (!(e instanceof ItemTaken)) throw e;
      const now = await read();
      return now?.documentId
        ? { kind: "booked", id: now.documentId, own: true }
        : { kind: "not_found" };
    },
  );
}

/**
 * The bill a person types for a file waiting in the inbox. Needs a supplier
 * (also when paid) and a total above 0; books, links and attaches at once, in
 * the organisation's turn.
 */
export async function saveBillForInboxItem(
  db: Db,
  orgId: string,
  inboxItemId: string,
  input: InboxBillInput,
): Promise<InboxBillResult> {
  if (!isUuid(inboxItemId)) return { kind: "not_found" };
  if (!hasSupplier(input.document)) {
    throw new InvalidContentError(
      "supplier_required",
      "A bill needs a supplier",
    );
  }
  return db.transaction(async (tx) => {
    await takeOrgTurn(tx, orgId);
    return saveLocked(tx, orgId, inboxItemId, input);
  });
}

/**
 * "Add my file to it": the file of an inbox item goes to a bill that has the
 * purchase already. Nothing is booked or paid.
 */
export async function linkInboxItemToBill(
  db: Db,
  orgId: string,
  inboxItemId: string,
  billId: string,
): Promise<InboxBillResult> {
  if (!isUuid(inboxItemId) || !isUuid(billId)) {
    return { kind: "not_found" };
  }
  return db
    .transaction(async (tx): Promise<InboxBillResult> => {
      await takeOrgTurn(tx, orgId);
      const row = await rowOfItem(tx, orgId, inboxItemId);
      if (!row) return { kind: "not_found" };
      if (row.documentId) {
        return { kind: "booked", id: row.documentId, own: true };
      }
      if (!isOpen(row)) return { kind: "not_found" };
      if (!row.storageKey) return { kind: "file_gone" };
      // The bill first, then the item: the order of every other writer.
      if (!(await lockBill(tx, orgId, billId))) return { kind: "not_found" };
      // Locks the file: its bytes stay, and no other bill takes it.
      await assertFileFree(tx, {
        orgId,
        documentId: billId,
        fileId: row.fileId!,
      });
      await takeItem(tx, orgId, row.id);
      // The item is taken now; the file sweep may have run just before.
      if (!(await isFileStored(tx, orgId, row.fileId))) {
        throw new FileGoneError();
      }
      const method = INBOX_ITEM_LINK_METHOD.ENTERED;
      if (!(await linkDocumentToBill(tx, orgId, row, billId, method))) {
        throw new ItemTaken();
      }
      return { kind: "saved", id: billId };
    })
    .catch((e: unknown): InboxBillResult => {
      const refused = fileRefusal(e);
      if (refused) return refused;
      // The bill is not there, void, or another organisation's.
      if (e instanceof ItemTaken) return { kind: "not_found" };
      if (e instanceof FileGoneError) return { kind: "file_gone" };
      throw e;
    });
}

/** What the bill form of an inbox item opens with; unread fields are null. */
export interface InboxDraft {
  id: string;
  fileName: string;
  mimeType: string;
  /** Null: the stored file is gone and has to be uploaded again. */
  storageKey: string | null;
  issueDate: string | null;
  number: string | null;
  supplierName: string | null;
  supplierTaxId: string | null;
  currency: string | null;
  total: string | null;
  /** The total of a half-read file: the person checks it. */
  totalUnchecked: boolean;
  /** The file is a supplier credit: its form, not the bill's. */
  creditNote: boolean;
  /** The words of the file about a payment. */
  quote: string | null;
  isReceipt: boolean;
}

/**
 * An item of the inbox a person may type a bill for, or the bill that already
 * stands on it. Null when it is not there, or not one of this organisation.
 */
export async function getInboxDraft(
  db: Db,
  orgId: string,
  inboxItemId: string,
): Promise<InboxDraft | { booked: string } | null> {
  if (!isUuid(inboxItemId)) return null;
  const row = await rowOfItem(db, orgId, inboxItemId);
  if (!row) return null;
  if (row.documentId) return { booked: row.documentId };
  const mail = row.source === INBOX_ITEM_SOURCE.MAILBOX;
  if (!mail || !isOpen(row) || !row.fileName) return null;
  const half = savedTotal(row.rawPayloadJson);
  return {
    id: row.id,
    fileName: row.fileName,
    mimeType: row.mimeType ?? "application/pdf",
    storageKey: row.storageKey,
    issueDate: row.issueDate,
    number: row.documentNumber,
    supplierName: row.counterpartyName,
    supplierTaxId: row.counterpartyTaxId,
    currency: row.currency,
    total: row.amount ?? half,
    totalUnchecked: !row.amount && !!half,
    quote:
      savedPaidProof(row.rawPayloadJson) ??
      savedPaymentQuote(row.rawPayloadJson),
    isReceipt: row.isReceipt,
    creditNote: isCredit(row.kind),
  };
}

/** The item of the inbox that waits with this file, or null. */
export async function waitingItemOfFile(
  db: Db,
  orgId: string,
  sha256: string,
): Promise<{ id: string; creditNote: boolean } | null> {
  const [row] = await db
    .select({ id: inboxItems.id, kind: inboxItems.kind })
    .from(inboxItems)
    .innerJoin(files, itemFileJoin)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(files.sha256, sha256),
        eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
        // Without its bytes the form cannot save: then an upload is the way.
        isNotNull(files.storedAt),
        openItem(),
      ),
    )
    .limit(1);
  return row ? { id: row.id, creditNote: isCredit(row.kind) } : null;
}

/**
 * A supplier credit takes the file of a credit note that waits in the inbox:
 * the item is linked to it and leaves, in the caller's transaction. False when
 * `documentId` is no supplier credit of the organisation, or no such item waits.
 */
export async function linkWaitingCredit(
  db: Db,
  orgId: string,
  documentId: string,
  sha256: string,
): Promise<boolean> {
  const waiting = await waitingItemOfFile(db, orgId, sha256);
  if (!waiting?.creditNote) return false;
  const [credit] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.id, documentId),
        eq(documents.kind, "supplier_credit"),
      ),
    );
  if (!credit) return false;
  const row = await rowOfItem(db, orgId, waiting.id);
  await takeItem(db, orgId, row.id);
  const method = INBOX_ITEM_LINK_METHOD.ENTERED;
  if (!(await linkDocumentToBill(db, orgId, row, documentId, method))) {
    throw new ItemTaken();
  }
  return true;
}

/**
 * The uploaded file of a new supplier credit: it goes on the credit, with the
 * waiting inbox item of the same bytes. Takes the organisation's turn.
 */
export async function giveCreditItsFile(
  tx: Db,
  orgId: string,
  creditId: string,
  fileId: string,
): Promise<void> {
  await takeOrgTurn(tx, orgId);
  await assertFileFree(tx, { orgId, documentId: creditId, fileId });
  const [file] = await tx
    .select({ sha256: files.sha256 })
    .from(files)
    .where(and(eq(files.orgId, orgId), eq(files.id, fileId)));
  if (file && (await linkWaitingCredit(tx, orgId, creditId, file.sha256))) {
    return;
  }
  await attachFile(tx, {
    orgId,
    documentId: creditId,
    fileId,
    provenance: "manual",
  });
}
