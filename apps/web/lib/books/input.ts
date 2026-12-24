import { InvalidContentError } from "./errors";

const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));

/** An ISO 4217 code this runtime knows; anything else is refused before it reaches a column. */
export function assertCurrency(code: string): void {
  if (!CURRENCIES.has(code)) {
    throw new InvalidContentError(
      "unknown_currency",
      "The currency is not a known ISO 4217 code",
    );
  }
}

/** A caller (an agent, a form) passes only the listed fields; the rest is refused, not written. */
export function assertKnownFields(
  input: object,
  allowed: readonly string[],
): void {
  const extra = Object.keys(input).filter((k) => !allowed.includes(k));
  if (extra.length > 0) {
    throw new InvalidContentError(
      "unknown_field",
      `Not a field of a document: ${extra.join(", ")}`,
    );
  }
}
