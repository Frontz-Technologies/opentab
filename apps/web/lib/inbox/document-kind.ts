import {
  INBOX_ITEM_DIRECTION,
  type InboxItemDirection,
} from "@opentab/db/schema";
import { SOURCE_RECORD_KIND, type SourceRecordKind } from "./types";

/**
 * The document kind an inbox item becomes, derived from its direction and
 * source record kind.
 */
export type InboxDocumentKind =
  "invoice" | "credit_note" | "bill" | "supplier_credit";

/**
 * Maps a direction and source record kind to the document kind it becomes:
 * credit notes split into supplier_credit (purchase) and credit_note (sale),
 * invoices and receipts into bill (purchase) and invoice (sale).
 */
export function documentKindOf(
  direction: InboxItemDirection,
  sourceKind: SourceRecordKind,
): InboxDocumentKind {
  if (sourceKind === SOURCE_RECORD_KIND.CREDIT_NOTE) {
    return direction === INBOX_ITEM_DIRECTION.PURCHASE
      ? "supplier_credit"
      : "credit_note";
  }
  return direction === INBOX_ITEM_DIRECTION.PURCHASE ? "bill" : "invoice";
}

/**
 * True for the credit document kinds, false for the others.
 */
export function isCredit(kind: string): boolean {
  return kind === "credit_note" || kind === "supplier_credit";
}
