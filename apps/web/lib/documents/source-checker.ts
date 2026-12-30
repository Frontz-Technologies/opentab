import type { Document, Expense, InboundDocument } from "@opentab/db/schema";
import { billSourceChange } from "./bill-source";
import type { AfterLink } from "./missing-vat";
import { prepareSourceOverwrite, type SourceChange } from "./source-overwrite";
import type { ExceptionRow } from "./types";

/**
 * The card's test for "Use myDATA values" over rows already loaded. A record
 * whose lines cannot be prepared (the country throws) gets no button.
 */
export function sourceChecker(
  expenseById: Map<string, Expense>,
  /** Bills and supplier credits, which take the expense slot of a card. */
  billById: Map<string, Document>,
  docById: Map<string, InboundDocument>,
  suppliers: ReadonlySet<string>,
  afterLink?: AfterLink,
) {
  return (row: ExceptionRow): SourceChange | null => {
    const doc = row.inboundDocumentId
      ? docById.get(row.inboundDocumentId)
      : undefined;
    if (row.flagKind !== "amount_mismatch" || !doc) return null;
    const id = row.expenseId;
    const expense = id ? expenseById.get(id) : undefined;
    const bill = id ? billById.get(id) : undefined;
    if (!expense && !bill) return null;
    let fill = null;
    try {
      fill = afterLink?.prepare?.(doc) ?? null;
    } catch {
      return null;
    }
    if (bill) return billSourceChange(doc, bill, fill)?.change ?? null;
    if (!expense) return null;
    const overwrite = prepareSourceOverwrite({
      doc,
      isPurchase: suppliers.has(doc.id),
      expense,
      fill,
    });
    return overwrite
      ? {
          expenseTotal: expense.total,
          expenseVat: expense.taxAmount,
          recordTotal: overwrite.total,
          recordVat: overwrite.taxAmount,
        }
      : null;
  };
}
