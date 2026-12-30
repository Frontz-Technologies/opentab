import { and, eq, isNull, or } from "drizzle-orm";
import {
  documentFlags,
  documents,
  inboundDocuments,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  createBill,
  FileInUseError,
  hasSupplier,
  InvalidContentError,
  Money,
  type NewDocument,
} from "@/lib/books";
import { billHeldBy } from "./bill-draft";
import { identityFromFields } from "./identity";
import { isUuid } from "./ids";
import { linkDocumentToBill, storedFileId } from "./link";
import { withOrgLock } from "./lock";
import { reconcileDocument } from "./reconcile";
import { NOT_INVOICE_REASON } from "./staged";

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
}

export type InboxBillResult =
  | { kind: "saved"; id: string }
  /** A bill already stands on this item, or looks like this purchase. */
  | { kind: "booked"; id: string }
  | { kind: "not_found" }
  /** The stored file is gone: it has to be uploaded again. */
  | { kind: "file_gone" };

/** The item was taken while its bill was being written. */
class ItemTaken extends Error {}

/** `isOpen` with no document yet, as the write's own condition. */
const stillOpen = (orgId: string, rowId: string) =>
  and(
    eq(inboundDocuments.orgId, orgId),
    eq(inboundDocuments.id, rowId),
    isNull(inboundDocuments.documentId),
    isNull(inboundDocuments.matchedExpenseId),
    or(
      eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
      and(
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.IGNORED),
        eq(inboundDocuments.ignoreReason, NOT_INVOICE_REASON),
      ),
    ),
  );

/** Waiting for a person: unmatched, or set aside as no invoice. */
const isOpen = (row: InboundDocument) =>
  row.status === INBOUND_DOCUMENT_STATUS.UNMATCHED ||
  (row.status === INBOUND_DOCUMENT_STATUS.IGNORED &&
    row.ignoreReason === NOT_INVOICE_REASON);

async function matchingBill(
  db: Db,
  orgId: string,
  rowId: string,
  input: InboxBillInput,
) {
  const { document, total } = input;
  const decision = await reconcileDocument(db, orgId, {
    // The item itself is not a waiting record of this purchase.
    rowId,
    ...identityFromFields(
      {
        direction: "purchase",
        partyTaxId: document.counterpartyTaxId,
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
    return decision.suggestion?.document ? decision.suggestion.expenseId : null;
  }
  const targets =
    decision.kind === "link" ? [decision.target] : decision.candidates;
  const found = targets.find((t) => t.type === "expense" && "document" in t);
  return found?.type === "expense" ? found.id : null;
}

/** Books, links and attaches in one transaction; a refusal leaves the item as it was. */
async function write(
  db: Db,
  orgId: string,
  row: InboundDocument,
  input: InboxBillInput,
  key: string,
): Promise<InboxBillResult> {
  return db.transaction(async (tx) => {
    const made = await createBill(tx, {
      document: input.document,
      paidOn: input.paidOn,
      fileId: await storedFileId(tx, orgId, row),
      importIdempotencyKey: key,
    });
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
    const taken = await tx
      .update(inboundDocuments)
      .set({ status: INBOUND_DOCUMENT_STATUS.UNMATCHED, ignoreReason: null })
      .where(stillOpen(orgId, row.id))
      .returning({ id: inboundDocuments.id });
    if (taken.length === 0) throw new ItemTaken();
    await tx
      .update(documentFlags)
      .set({ status: DOCUMENT_FLAG_STATUS.RESOLVED })
      .where(
        and(
          eq(documentFlags.orgId, orgId),
          eq(documentFlags.inboundDocumentId, row.id),
          eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
        ),
      );
    const method = INBOUND_DOCUMENT_LINK_METHOD.ENTERED;
    if (!(await linkDocumentToBill(tx, orgId, row, made.id, method))) {
      throw new ItemTaken();
    }
    return { kind: "saved", id: made.id };
  });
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
  const read = async () =>
    (
      await db
        .select()
        .from(inboundDocuments)
        .where(
          and(
            eq(inboundDocuments.id, rowId),
            eq(inboundDocuments.orgId, orgId),
          ),
        )
    )[0];
  const row = await read();
  if (!row) return { kind: "not_found" };
  if (row.documentId) return { kind: "booked", id: row.documentId };
  if (!isOpen(row)) return { kind: "not_found" };
  if (!row.filePath || !row.contentSha256) return { kind: "file_gone" };
  const match = input.isNew
    ? null
    : await matchingBill(db, orgId, row.id, input);
  if (match) return { kind: "booked", id: match };
  return write(db, orgId, row, input, key).catch(
    async (e: unknown): Promise<InboxBillResult> => {
      if (e instanceof FileInUseError) {
        return { kind: "booked", id: e.documentId };
      }
      if (!(e instanceof ItemTaken)) throw e;
      const now = await read();
      return now?.documentId
        ? { kind: "booked", id: now.documentId }
        : { kind: "not_found" };
    },
  );
}

/**
 * The bill a person types for a file waiting in the inbox. Needs a supplier
 * (also when paid) and a total above 0; books, links and attaches at once, in
 * the organisation's turn.
 */
export function saveBillForInboxItem(
  db: Db,
  orgId: string,
  inboundDocumentId: string,
  input: InboxBillInput,
): Promise<InboxBillResult> {
  if (!isUuid(inboundDocumentId)) return Promise.resolve({ kind: "not_found" });
  if (!hasSupplier(input.document)) {
    return Promise.reject(
      new InvalidContentError("supplier_required", "A bill needs a supplier"),
    );
  }
  return withOrgLock(orgId, () =>
    saveLocked(db, orgId, inboundDocumentId, input),
  );
}
