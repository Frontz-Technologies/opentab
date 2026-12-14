// The totals a fill would write for a record, prepared before any link is
// made. Screening a bridge candidate needs them up front: a candidate with no
// VAT may only take the fill when the fill writes the candidate's own total.
// The same builder and guards as fill-vat, so the two can never disagree.

import {
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocument,
} from "@opentab/db/schema";
import { isPurchaseRecord, purchaseNeedsPerson } from "./purchase-record";
import {
  BuildError,
  payloadAsInvoice,
  receivedExpenseLines,
} from "./received-builder";
import { fromCents, toCents, ZERO } from "./money-cents";

/**
 * The total and VAT the fill would write: the document's lines, summed in
 * integer cents. Null when the row is not a tax office purchase the fill can
 * serve, or the payload does not build. Throws on amounts the builder itself
 * rejects, as the fill path does.
 */
export function preparedProposal(
  row: InboundDocument,
): { total: string; vat: string } | null {
  // A transmitted purchase is built with the same per-type VAT rules.
  if (
    row.source !== INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED &&
    !isPurchaseRecord(row)
  ) {
    return null;
  }
  if (purchaseNeedsPerson(row)) return null;
  let items;
  try {
    items = receivedExpenseLines(
      row,
      payloadAsInvoice(row.rawPayloadJson),
    ).items;
  } catch (err) {
    if (err instanceof BuildError) return null;
    throw err;
  }
  let total = ZERO;
  let vat = ZERO;
  for (const item of items) {
    total += toCents(item.unitPrice) + toCents(item.taxAmount);
    vat += toCents(item.taxAmount);
  }
  return { total: fromCents(total), vat: fromCents(vat) };
}
