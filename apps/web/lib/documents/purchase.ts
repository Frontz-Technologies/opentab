import {
  INBOUND_DOCUMENT_DIRECTION,
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocument,
} from "@opentab/db/schema";
import { SOURCE_RECORD_KIND } from "./types";

/**
 * A transmitted record the business made as buyer (the purchase direction):
 * its stored counterparty is the issuer, the supplier. Received and mail
 * records are purchases too but are not "transmitted".
 */
export function isTransmittedPurchase(
  row: Pick<InboundDocument, "source" | "direction">,
): boolean {
  return (
    row.source === INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED &&
    row.direction === "purchase"
  );
}

/** A supplier credit note, from any source (myDATA, mail): it books a negative expense. */
export function isReceivedCreditNoteRow(
  row: Pick<InboundDocument, "kind" | "direction">,
): boolean {
  return (
    row.kind === SOURCE_RECORD_KIND.CREDIT_NOTE &&
    row.direction === INBOUND_DOCUMENT_DIRECTION.PURCHASE
  );
}
