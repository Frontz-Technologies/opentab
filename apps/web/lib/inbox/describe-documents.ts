import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { documents, type Document } from "@opentab/db/schema";
import { signedBillTotal } from "./bill-total";
import type { ExceptionView } from "./describe-exceptions";

type Described = Partial<Omit<ExceptionView, "kind">> & {
  day?: string | null;
};

/** Live documents among `ids` in `orgId`; other organisations are left out. */
export async function loadDocumentRows(
  db: Db,
  orgId: string,
  ids: string[],
): Promise<Document[]> {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        isNull(documents.deletedAt),
        inArray(documents.id, ids),
      ),
    );
}

/**
 * Puts each document's card fields into the map of its type: invoice,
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
      amount: d.direction === "sale" ? d.taxInclusiveTotal : signedBillTotal(d),
      currency: d.currencyCode,
      day: d.issueDate,
    });
  }
}
