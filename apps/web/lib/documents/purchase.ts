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

/** A record that does not reconcile (its stored review reason): amounts are never set from it. */
export function purchaseNeedsPerson(
  row: Pick<InboundDocument, "reviewReason">,
): boolean {
  return row.reviewReason !== null;
}

/** The ids of the rows among `rows` that need a person (see `purchaseNeedsPerson`). */
export function purchasesNeedingPerson(
  rows: Pick<InboundDocument, "id" | "reviewReason">[],
): Set<string> {
  return new Set(rows.filter(purchaseNeedsPerson).map((r) => r.id));
}
