import type { Document, InboxItem } from "@opentab/db/schema";
import { sameMoney } from "./draft-expense";
import type { Difference } from "./reconcile-types";

/**
 * Whether the card states other figures than the record holds. A day it does
 * not name is the document's.
 */
export function isAheadOf(
  detail: unknown,
  row: InboxItem,
  document: Document,
): boolean {
  const card = detail as {
    documentAmount?: string;
    documentVat?: string | null;
    differences?: Difference[];
  };
  const day = card.differences?.find((d) => d.field === "date")?.theirs;
  return (
    !sameMoney(card.documentAmount ?? null, row.amount) ||
    !sameMoney(card.documentVat ?? null, row.bookedVat) ||
    (day ?? document.issueDate) !== (row.issueDate ?? document.issueDate)
  );
}
