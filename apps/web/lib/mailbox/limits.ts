/** Caps on what one mail, one run and one day may bring in. Constants, not env. */
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
/**
 * Base64 grows data by 4/3, and line breaks (78 per 76 characters) add a
 * little more: the largest legal encoded size of a file at the limit.
 */
export const MAX_ENCODED_BYTES = Math.ceil(
  ((MAX_FILE_BYTES * 4) / 3) * (78 / 76),
);
export const MIN_IMAGE_BYTES = 10 * 1024;
export const MAX_PARTS_PER_MESSAGE = 10;
export const MAX_FILES_PER_RUN = 20;
export const MAX_FILES_PER_DAY = 100;
/** Walk limits for a body structure, tighter than `limitStructure`. */
export const MAX_PICK_NODES = 300;
export const MAX_PICK_DEPTH = 6;
export const MAX_RECENT_SKIPPED = 20;
/** Days a file judged not to be an invoice is kept after it arrived. */
export const NOT_INVOICE_KEEP_DAYS = 30;
