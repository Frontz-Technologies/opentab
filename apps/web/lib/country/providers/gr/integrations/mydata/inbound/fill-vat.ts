// A mail draft has one 0% line, so the VAT report misses it. When a tax office
// bill links to it, this states the record's lines and VAT for the books.

import {
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocument,
} from "@opentab/db/schema";
import { isPurchaseRecord } from "./purchase-record";
import {
  statedTotals,
  type AfterLink,
  type PreparedVatFill,
} from "@/lib/documents";
import {
  BuildError,
  payloadAsInvoice,
  receivedRecordInput,
} from "./received-builder";

/**
 * What a fill would write, prepared without a transaction. Null when the row is
 * not a tax office purchase the fill can serve, or the lines do not build.
 * Throws on anything else.
 */
function prepareFill(row: InboundDocument): PreparedVatFill | null {
  // A transmitted purchase is built with the same per-type VAT rules.
  if (
    row.source !== INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED &&
    !isPurchaseRecord(row)
  ) {
    return null;
  }
  if (row.reviewReason !== null) return null;
  try {
    const { content } = receivedRecordInput(
      row,
      payloadAsInvoice(row.rawPayloadJson),
    );
    return { content, ...statedTotals(content) };
  } catch (err) {
    if (err instanceof BuildError) return null;
    throw err;
  }
}

/** Nothing is written here: the books take the lines when the fill applies. */
export const fillMissingVat: AfterLink = { prepare: prepareFill };
