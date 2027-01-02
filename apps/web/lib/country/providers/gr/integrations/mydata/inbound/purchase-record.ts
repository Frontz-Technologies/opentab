import type { InboxItem } from "@opentab/db/schema";
import { INBOX_ITEM_SOURCE } from "@opentab/db/schema";
import { purchaseInvoiceTypes } from "./document-policy";

type PurchaseRow = Pick<InboxItem, "source" | "rawPayloadJson">;

const PURCHASE_TYPES = new Set(purchaseInvoiceTypes());

// Control characters would make the inbox module reject the whole record.
const CONTROL = /[\u0000-\u001f\u007f]+/g;

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" ? (v as Record<string, unknown>) : null;

/** Read from the stored payload, so older rows qualify. */
export function isPurchaseRecord(row: PurchaseRow): boolean {
  if (row.source !== INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED) return false;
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
 * The business is the counterpart, so the supplier is the issuer. A 13.x issuer
 * may have no VAT number.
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
