// Blanks and zero-width characters (ZWSP, ZWNJ, word joiner, BOM) that a file
// may leave at the ends of a cell.
const EDGE = /^[\s\u200b-\u200d\u2060\ufeff]+|[\s\u200b-\u200d\u2060\ufeff]+$/g;

/**
 * One way to read a text cell of a file, so that "INV-1 " and "INV-1" are one
 * number and an invisible character is no text.
 */
export function cellText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.normalize("NFC").replace(EDGE, "");
}
