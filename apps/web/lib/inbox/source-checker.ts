import type { Document, InboxItem } from "@opentab/db/schema";
import { billSourceChange, type SourceChange } from "./bill-source";
import { sameMoney } from "./draft-expense";
import type { AfterLink } from "./missing-vat";
import type { ExceptionRow } from "./types";

/**
 * The card's test for "Use myDATA values" over rows already loaded. A record
 * whose lines cannot be prepared (the country throws) gets no button.
 */
export function sourceChecker(
  /** Bills and supplier credits, which take the expense slot of a card. */
  billById: Map<string, Document>,
  docById: Map<string, InboxItem>,
  afterLink?: AfterLink,
) {
  return (row: ExceptionRow): SourceChange | null => {
    const doc = row.inboxItemId ? docById.get(row.inboxItemId) : undefined;
    if (row.flagKind !== "amount_mismatch" || !doc) return null;
    const bill = row.expenseId ? billById.get(row.expenseId) : undefined;
    if (!bill) return null;
    // A read that could not be stored: the card is ahead of the record.
    const asked = (row.flagDetail as { documentAmount?: string } | null)
      ?.documentAmount;
    if (asked && !sameMoney(asked, doc.amount)) return null;
    let fill = null;
    try {
      fill = afterLink?.prepare(doc) ?? null;
    } catch {
      return null;
    }
    return billSourceChange(doc, bill, fill)?.change ?? null;
  };
}
