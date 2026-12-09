// Reads numbers the way the official myDATA schema does (`AmountType`:
// xs:decimal, at most 2 fraction digits, not below 0, 15 digits). Any lexical
// form of such a decimal is accepted; nothing is ever rounded.

export const AMOUNT_REASONS = [
  "missing",
  "empty",
  "negative",
  "decimals",
  "too_long",
  "not_number",
] as const;

export type AmountReason = (typeof AMOUNT_REASONS)[number];

export type AmountResult =
  | { ok: true; value: string }
  | { ok: false; reason: AmountReason };

// The form the sync always accepted; returned as is so stored text does not change.
const PLAIN = /^\d{1,13}(\.\d{1,2})?$/;
const LEXICAL = /^([+-]?)(\d*)(?:\.(\d*))?$/;
const MAX_DIGITS = 15;

/**
 * Checks any other xs:decimal form and returns its plain text: no sign, no
 * leading zeros, at most 2 fraction digits.
 */
function parseLexical(text: string): AmountResult {
  const m = LEXICAL.exec(text);
  const intRaw = m?.[2] ?? "";
  const frac = m?.[3] ?? "";
  if (!m || (intRaw === "" && frac === "")) {
    return { ok: false, reason: "not_number" };
  }
  // Linear on purpose: a long input must not cost more than its length.
  if (/[1-9]/.test(frac.slice(2))) return { ok: false, reason: "decimals" };
  const significant = frac.slice(0, 2).replace(/0+$/, "");

  const int = intRaw.replace(/^0+/, "");
  const isZero = int === "" && significant === "";
  // "-0.00" is zero, which the schema allows.
  if (m[1] === "-" && !isZero) return { ok: false, reason: "negative" };
  if (int.length + significant.length > MAX_DIGITS) {
    return { ok: false, reason: "too_long" };
  }
  // Only trailing zeros go: `significant` has at most 2 digits.
  const fracOut = frac.length > 2 ? frac.slice(0, 2) : frac;
  return {
    ok: true,
    value: (int === "" ? "0" : int) + (fracOut ? `.${fracOut}` : ""),
  };
}

const XML_SPACE = new Set([" ", "\t", "\r", "\n"]);

/** xs:decimal collapses only XML whitespace; `trim()` would accept more. */
function trimXml(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && XML_SPACE.has(value[start]!)) start++;
  while (end > start && XML_SPACE.has(value[end - 1]!)) end--;
  return value.slice(start, end);
}

/**
 * Returns the amount as `d+` or `d+.d{1,2}` text, or the reason it is not one.
 * Text that was already plain stays byte-identical. The reason never holds
 * the value.
 */
export function parseXsdAmount(input: unknown): AmountResult {
  if (input === undefined || input === null) {
    return { ok: false, reason: "missing" };
  }
  if (typeof input !== "string") return { ok: false, reason: "not_number" };
  const text = trimXml(input);
  if (text === "") return { ok: false, reason: "empty" };
  if (PLAIN.test(text)) return { ok: true, value: text };
  return parseLexical(text);
}
