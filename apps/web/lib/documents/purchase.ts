import {
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocument,
} from "@opentab/db/schema";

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
