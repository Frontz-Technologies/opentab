// Blanks and invisible characters (ZWSP, ZWNJ, word joiner, BOM, soft hyphen,
// LRM, RLM, invisible times, divide, dot and operator) that a file may leave
// at the ends of a cell.
const EDGE =
  /^[\s\u00ad\u200b-\u200f\u2060-\u2064\ufeff]+|[\s\u00ad\u200b-\u200f\u2060-\u2064\ufeff]+$/g;

/**
 * One way to read a text cell of a file, so that "INV-1 " and "INV-1" are one
 * number and an invisible character is no text.
 */
export function cellText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.normalize("NFC").replace(EDGE, "");
}
