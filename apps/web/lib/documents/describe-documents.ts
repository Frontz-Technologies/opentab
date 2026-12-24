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

/** Live documents of `kinds` among `ids` in `orgId`; other kinds and organisations are left out. */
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
 * Puts each document's card fields into the map of its old type: invoice,
 * credit note, or expense for a purchase kind. A sale shows its gross total
 * (before withholding); a purchase its payable total, negative for a credit.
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
      amount:
        d.direction === "sale"
          ? d.taxInclusiveTotal
          : SIGN[d.kind as Kind] < 0
            ? `-${d.payableTotal}`
            : d.payableTotal,
      currency: d.currencyCode,
      day: d.issueDate,
    });
  }
}

/** Copies each row's `document_id` into the matched-id column of the document's kind, so the card code reads it like an old link. */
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
