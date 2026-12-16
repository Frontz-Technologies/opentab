import { MAX_RECEIPT_BYTES, RECEIPT_TYPES } from "@/lib/receipt-limits";

export { MAX_RECEIPT_BYTES };

export type ReceiptCheck =
  | { ok: true; mime: string; ext: string }
  | { ok: false; code: "empty" | "tooLarge" | "type" };

/**
 * The type of a receipt file, read from its first bytes. A file name or a
 * browser-reported type is never trusted: an executable renamed to `.pdf`
 * has no PDF signature and is refused.
 */
export function sniffReceiptType(
  bytes: Uint8Array,
): { mime: string; ext: string } | null {
  const type = RECEIPT_TYPES.find((t) => t.matches(bytes));
  return type ? { mime: type.mime, ext: type.ext } : null;
}

/** Checks size and real type of an uploaded receipt file. */
export function checkReceiptFile(bytes: Uint8Array): ReceiptCheck {
  if (bytes.length === 0) return { ok: false, code: "empty" };
  if (bytes.length > MAX_RECEIPT_BYTES) return { ok: false, code: "tooLarge" };
  const type = sniffReceiptType(bytes);
  return type ? { ok: true, ...type } : { ok: false, code: "type" };
}
