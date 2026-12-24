import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  documents,
  type Document,
  type InboundDocument,
} from "@opentab/db/schema";
import { SIGN, type Kind } from "@/lib/books";
import type { ExceptionView } from "./describe-exceptions";

type Described = Partial<Omit<ExceptionView, "kind">> & {
  day?: string | null;
};

/** The live documents of the enabled kinds among `ids`, scoped to `orgId`; ids of other kinds or organisations are left out. */
export async function loadDocumentRows(
  db: Db,
  orgId: string,
  kinds: readonly Kind[],
  ids: string[],
): Promise<Document[]> {
  if (kinds.length === 0 || ids.length === 0) return [];
  return db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        isNull(documents.deletedAt),
        inArray(documents.id, ids),
        inArray(documents.kind, [...kinds]),
      ),
    );
}

/**
 * Adds what a card says of each document to the maps of the old ids: an
 * invoice and a credit note in their own, a purchase kind as the expense. A
 * credit's amount is negative, as the old rows were.
 */
export function describeDocuments(
  rows: Document[],
  into: {
    byExpense: Map<string, Described>;
    byInvoice: Map<string, Described>;
    byCreditNote: Map<string, Described>;
  },
): void {
  for (const d of rows) {
    const slot =
      d.kind === "invoice"
        ? into.byInvoice
        : d.kind === "credit_note"
          ? into.byCreditNote
          : into.byExpense;
    slot.set(d.id, {
      number: d.number,
      counterparty: d.counterpartyName,
      amount: SIGN[d.kind as Kind] < 0 ? `-${d.payableTotal}` : d.payableTotal,
      currency: d.currencyCode,
      day: d.issueDate,
    });
  }
}

/**
 * Source rows linked to a `document` as the old matched ids the card code
 * reads: the id lands in the slot of the document's kind.
 */
export function linkedToDocuments(
  rows: InboundDocument[],
  linked: Document[],
): InboundDocument[] {
  const kindOf = new Map(linked.map((d) => [d.id, d.kind]));
  return rows.map((r) => {
    const kind = r.documentId ? kindOf.get(r.documentId) : undefined;
    if (!kind) return r;
    return {
      ...r,
      matchedInvoiceId: kind === "invoice" ? r.documentId : r.matchedInvoiceId,
      matchedCreditNoteId:
        kind === "credit_note" ? r.documentId : r.matchedCreditNoteId,
      matchedExpenseId:
        kind === "bill" || kind === "supplier_credit"
          ? r.documentId
          : r.matchedExpenseId,
    };
  });
}
