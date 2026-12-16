import { MAX_RECEIPT_BYTES } from "@/lib/receipt-limits";

export { MAX_RECEIPT_BYTES };

export type ReceiptCheck =
  | { ok: true; mime: string; ext: string }
  | { ok: false; code: "empty" | "tooLarge" | "type" };

/** Extensions of the receipt types `sniffReceiptType` accepts. */
export const RECEIPT_FILE_EXTENSIONS = ["pdf", "jpg", "png", "webp"] as const;

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) =>
  signature.every((byte, i) => bytes[offset + i] === byte);

/**
 * The type of a receipt file, read from its first bytes. A file name or a
 * browser-reported type is never trusted: an executable renamed to `.pdf`
 * has no PDF signature and is refused.
 */
export function sniffReceiptType(
  bytes: Uint8Array,
): { mime: string; ext: string } | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return { mime: "application/pdf", ext: "pdf" };
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mime: "image/png", ext: "png" };
  }
  // "RIFF", four size bytes, "WEBP"
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return { mime: "image/webp", ext: "webp" };
  }
  return null;
}

/** Checks size and real type of an uploaded receipt file. */
export function checkReceiptFile(bytes: Uint8Array): ReceiptCheck {
  if (bytes.length === 0) return { ok: false, code: "empty" };
  if (bytes.length > MAX_RECEIPT_BYTES) return { ok: false, code: "tooLarge" };
  const type = sniffReceiptType(bytes);
  return type ? { ok: true, ...type } : { ok: false, code: "type" };
}
