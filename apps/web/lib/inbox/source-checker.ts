import type { Document, InboxItem } from "@opentab/db/schema";
import { billSourceChange, type SourceChange } from "./bill-source";
import { isAheadOf } from "./card-figures";
import type { AfterLink } from "./missing-vat";
import type { ExceptionRow } from "./types";

/**
 * The card's test for "Use myDATA values" over rows already loaded. A record
 * whose lines cannot be prepared (the country throws) gets no button.
 */
export function sourceChecker(
  /** Bills and supplier credits, which a card can take its values from. */
  billById: Map<string, Document>,
  docById: Map<string, InboxItem>,
  afterLink?: AfterLink,
) {
  return (row: ExceptionRow): SourceChange | null => {
    const doc = row.inboxItemId ? docById.get(row.inboxItemId) : undefined;
    if (row.flagKind !== "amount_mismatch" || !doc) return null;
    const bill = row.documentId ? billById.get(row.documentId) : undefined;
    if (!bill) return null;
    // A read that could not be stored: its card is ahead of the record.
    const card = row.flagDetail as { reason?: string } | null;
    if (card?.reason === "source_differs" && isAheadOf(card, doc, bill)) {
      return null;
    }
    let fill = null;
    try {
      fill = afterLink?.prepare(doc) ?? null;
    } catch {
      return null;
    }
    return billSourceChange(doc, bill, fill)?.change ?? null;
  };
}
