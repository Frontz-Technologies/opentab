import type { InboundDocument } from "@opentab/db/schema";
import { INBOUND_DOCUMENT_SOURCE } from "@opentab/db/schema";
import { purchaseInvoiceTypes } from "./document-policy";
import { purchaseVatTreatment } from "./purchase-vat";
import type { ParsedInvoice } from "./types";

type PurchaseRow = Pick<InboundDocument, "source" | "rawPayloadJson">;

const PURCHASE_TYPES = new Set(purchaseInvoiceTypes());

// Control characters would make the documents module reject the whole record.
const CONTROL = /[\u0000-\u001f\u007f]+/g;

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" ? (v as Record<string, unknown>) : null;

/**
 * True for a transmitted record whose type the business records as buyer
 * (13.x, 14.1-14.4, 14.30, 16.1 and the credit types 13.31, 14.31). Judged
 * from the stored payload, so rows stored before this existed qualify. A
 * missing or malformed payload is not a purchase.
 */
export function isPurchaseRecord(row: PurchaseRow): boolean {
  if (row.source !== INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED) return false;
  const type = asRecord(
    asRecord(row.rawPayloadJson)?.invoiceHeader,
  )?.invoiceType;
  return typeof type === "string" && PURCHASE_TYPES.has(type);
}

function cleanText(value: unknown, max: number): string | null {
  const text =
    typeof value === "string"
      ? value.replace(CONTROL, " ").trim().slice(0, max)
      : "";
  return text === "" ? null : text;
}

/**
 * The supplier of a purchase record: its issuer (the business is the
 * counterpart). `taxId` is null when the issuer has no VAT number, as a 13.x
 * may. Null when the row is not a purchase record.
 */
export function purchaseSupplierOf(
  row: PurchaseRow,
): { name: string | null; taxId: string | null } | null {
  if (!isPurchaseRecord(row)) return null;
  const issuer = asRecord(asRecord(row.rawPayloadJson)?.issuer);
  return {
    name: cleanText(issuer?.name, 255),
    taxId: cleanText(issuer?.vatNumber, 50),
  };
}

/**
 * True for a purchase record whose VAT is not to be booked by a machine:
 * VAT on a reverse-charge type. Such a record is never turned into amounts,
 * not by a sync, a link or "use the source total".
 */
export function purchaseNeedsPerson(row: PurchaseRow): boolean {
  if (!isPurchaseRecord(row)) return false;
  try {
    return purchaseVatTreatment(row.rawPayloadJson as ParsedInvoice) === "flag";
  } catch {
    // A payload that cannot be read is not booked by a machine either.
    return true;
  }
}
