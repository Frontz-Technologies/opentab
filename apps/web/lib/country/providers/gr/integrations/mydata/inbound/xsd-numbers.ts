// Reads numbers the way the official myDATA schema does (`AmountType`:
// xs:decimal, at most 2 fraction digits, not below 0, 15 digits). Any lexical
// form of such a decimal is accepted; nothing is ever rounded.

export type AmountReason =
  | "missing"
  | "empty"
  | "negative"
  | "decimals"
  | "too_long"
  | "not_number";

export type AmountResult =
  | { ok: true; value: string }
  | { ok: false; reason: AmountReason };

export const AMOUNT_REASONS: readonly AmountReason[] = [
  "missing",
  "empty",
  "negative",
  "decimals",
  "too_long",
  "not_number",
];

const PLAIN = /^\d{1,13}(\.\d{1,2})?$/;
const LEXICAL = /^([+-]?)(\d*)(?:\.(\d*))?$/;
const MAX_DIGITS = 15;

/** The checks for a decimal that is not already in plain form. */
function parseLexical(text: string): AmountResult {
  const m = LEXICAL.exec(text);
  const intRaw = m?.[2] ?? "";
  const frac = m?.[3] ?? "";
  if (!m || (intRaw === "" && frac === "")) {
    return { ok: false, reason: "not_number" };
  }
  const significant = frac.replace(/0+$/, "");
  if (significant.length > 2) return { ok: false, reason: "decimals" };

  const int = intRaw.replace(/^0+/, "");
  const isZero = int === "" && significant === "";
  if (m[1] === "-" && !isZero) return { ok: false, reason: "negative" };
  if (int.length + significant.length > MAX_DIGITS) {
    return { ok: false, reason: "too_long" };
  }
  const fracOut = frac.length > 2 ? frac.slice(0, 2) : frac;
  return {
    ok: true,
    value: (int === "" ? "0" : int) + (fracOut ? `.${fracOut}` : ""),
  };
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
  const text = input.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
  if (text === "") return { ok: false, reason: "empty" };
  if (PLAIN.test(text)) return { ok: true, value: text };
  return parseLexical(text);
}
