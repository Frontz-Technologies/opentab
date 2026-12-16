/** Largest receipt file a user can attach: 10 MiB. Client-safe, shared by the form and the server check. */
export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) =>
  signature.every((byte, i) => bytes[offset + i] === byte);

/**
 * The one table of accepted receipt types, in sniff order: extension, MIME
 * type and the first-bytes check. The upload check and the log scrubber both
 * read it.
 */
export const RECEIPT_TYPES = [
  {
    ext: "pdf",
    mime: "application/pdf",
    matches: (bytes: Uint8Array) =>
      startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]),
  },
  {
    ext: "jpg",
    mime: "image/jpeg",
    matches: (bytes: Uint8Array) => startsWith(bytes, [0xff, 0xd8, 0xff]),
  },
  {
    ext: "png",
    mime: "image/png",
    matches: (bytes: Uint8Array) =>
      startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
  {
    ext: "webp",
    mime: "image/webp",
    // "RIFF", four size bytes, "WEBP"
    matches: (bytes: Uint8Array) =>
      startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
      startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8),
  },
] as const;

/** File extensions that log scrubbing recognises as receipt file names, derived from the table. The upload check reads the file's first bytes, not its name. */
export const RECEIPT_FILE_EXTENSIONS: readonly (typeof RECEIPT_TYPES)[number]["ext"][] =
  RECEIPT_TYPES.map((t) => t.ext);
