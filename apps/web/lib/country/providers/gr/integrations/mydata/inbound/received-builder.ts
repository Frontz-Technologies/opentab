// Reads one stored received myDATA document as its bill: the supplier and the
// record's own amounts. Writes nothing; the documents engine books it.

import { INBOX_ITEM_SOURCE, type InboxItem } from "@opentab/db/schema";
import {
  planSourceBill,
  type DraftPlan,
  type NotDraftableReason,
} from "@/lib/inbox";
import { recordPaidOnSpot } from "./document-policy";
import { receivedDocumentInput } from "./received-document-input";
import { purchaseSupplierOf } from "./purchase-record";
import { interpretPurchase, type PurchaseReading } from "./interpret";
import type { ParsedInvoice } from "@opentab/country-gr/mydata";
import { checkLineTotals } from "./vat-groups";

/** A failure with a short code that is safe to store and show. */
export class BuildError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "BuildError";
  }
}

/**
 * The stored payload is the parsed invoice. It was validated when it was
 * fetched; this only guards the shape the builder reads.
 */
export function payloadAsInvoice(raw: unknown): ParsedInvoice {
  const p = raw as Partial<ParsedInvoice> | null;
  if (
    !p ||
    typeof p !== "object" ||
    !Array.isArray(p.invoiceDetails) ||
    p.invoiceDetails.length === 0 ||
    !p.invoiceSummary ||
    !p.invoiceHeader
  ) {
    throw new BuildError("bad_payload");
  }
  return p as ParsedInvoice;
}

/** How a transmitted purchase is read; null for a received document, booked as sent. */
function purchaseReading(
  row: InboxItem,
  invoice: ParsedInvoice,
): PurchaseReading | null {
  return row.source === INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED
    ? interpretPurchase(invoice)
    : null;
}

/** The supplier named on a line. A purchase row not repaired yet still names the business: use the issuer. */
function supplierLabel(row: InboxItem): string {
  const supplier = purchaseSupplierOf(row);
  const name = supplier ? supplier.name : row.counterpartyName;
  return (name || row.documentNumber || "myDATA").slice(0, 255);
}

/**
 * The lines, amounts and note of a stored record: the one reading that a sync,
 * the button and a fill all book. Throws BuildError ("totals_mismatch") when
 * line sums differ by over a cent, ("kept_back_exceeds_total") when more is
 * withheld than the document is worth, and ("vat_without_rate") for VAT on a
 * line with no rate.
 */
export function receivedRecordInput(row: InboxItem, invoice: ParsedInvoice) {
  if (!checkLineTotals(invoice.invoiceDetails, invoice.invoiceSummary).ok) {
    throw new BuildError("totals_mismatch");
  }
  const input = receivedDocumentInput(
    invoice,
    purchaseReading(row, invoice),
    supplierLabel(row),
  );
  if (typeof input === "string") throw new BuildError(input);
  return input;
}

/**
 * The bill (or supplier credit) of a received document, planned before any
 * write. Returns null when a person must review. Throws as `receivedRecordInput`.
 */
export async function prepareReceived(
  row: InboxItem,
  invoice: ParsedInvoice,
): Promise<DraftPlan | null> {
  if (row.reviewReason) return null;
  const input = receivedRecordInput(row, invoice);
  const taxId = invoice.issuer?.vatNumber;
  return planSourceBill(row, {
    content: input.content,
    internalNotes: input.internalNotes,
    mismatch: input.mismatch,
    issueDate: invoice.invoiceHeader.issueDate,
    grossTotal: invoice.invoiceSummary.totalGrossValue,
    paidOnSpot: !!recordPaidOnSpot(invoice),
    supplier: taxId
      ? {
          taxId,
          country: invoice.issuer?.country,
          name: row.counterpartyName,
        }
      : null,
  });
}

/** What a person is told for each way a stored record cannot be planned. */
const REFUSED: Partial<Record<BuildError["code"], NotDraftableReason>> = {
  totals_mismatch: "credit_totals",
  kept_back_exceeds_total: "build_kept_back",
  vat_without_rate: "build_vat_without_rate",
  bad_payload: "incomplete",
};

/**
 * Plans a stored received record from its own payload, same write as a sync.
 * One that cannot be booked is refused with the reason for the person.
 */
export async function prepareReceivedFromRow(
  row: InboxItem,
): Promise<DraftPlan | { refused: NotDraftableReason }> {
  try {
    const plan = await prepareReceived(
      row,
      payloadAsInvoice(row.rawPayloadJson),
    );
    return plan ?? { refused: "source_review" };
  } catch (err) {
    const refused = err instanceof BuildError ? REFUSED[err.code] : undefined;
    if (refused) return { refused };
    throw err;
  }
}
