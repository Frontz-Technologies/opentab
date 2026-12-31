import {
  INBOX_ITEM_DIRECTION,
  INBOX_ITEM_SOURCE,
  type InboxItem,
} from "@opentab/db/schema";
import { SOURCE_RECORD_KIND } from "./types";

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

/** A supplier credit note, from any source (myDATA, mail): it books a negative expense. */
export function isReceivedCreditNoteRow(
  row: Pick<InboxItem, "kind" | "direction">,
): boolean {
  return (
    row.kind === SOURCE_RECORD_KIND.CREDIT_NOTE &&
    row.direction === INBOX_ITEM_DIRECTION.PURCHASE
  );
}
