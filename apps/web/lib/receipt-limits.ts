/** Largest receipt file a user can attach: 10 MiB. Client-safe, shared by the form and the server check. */
export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

/** Extensions of the receipt types the upload check accepts (see `sniffReceiptType`). */
export const RECEIPT_FILE_EXTENSIONS = ["pdf", "jpg", "png", "webp"] as const;
