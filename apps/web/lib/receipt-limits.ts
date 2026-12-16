/** Largest receipt file a user can attach: 10 MiB. Client-safe, shared by the form and the server check. */
export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

/** File extensions that log scrubbing recognises as receipt file names. The upload check reads the file's first bytes, not its name. */
export const RECEIPT_FILE_EXTENSIONS = ["pdf", "jpg", "png", "webp"] as const;
