import {
  INBOX_ITEM_DIRECTION,
  INBOX_ITEM_SOURCE,
  type InboxItem,
} from "@opentab/db/schema";
import { isCredit } from "./document-kind";

/**
 * A purchase the business made as buyer: its counterparty is the issuer
 * (supplier). Received and mail records are purchases too, but not transmitted.
 */
export function isTransmittedPurchase(
  row: Pick<InboxItem, "source" | "direction">,
): boolean {
  return (
    row.source === INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED &&
    row.direction === "purchase"
  );
}

/** A supplier credit note, from any source (myDATA, mail): it is booked as a supplier credit. */
export function isReceivedCreditNoteRow(
  row: Pick<InboxItem, "kind" | "direction">,
): boolean {
  return isCredit(row.kind) && row.direction === INBOX_ITEM_DIRECTION.PURCHASE;
}
