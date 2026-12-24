import { EU_COUNTRY_CODES } from "@/lib/utils";

export interface CanonicalTaxId {
  /** Bare: upper case letters and digits, no country prefix. */
  number: string;
  country: string | null;
}

const isGreek = (code: string | null | undefined) =>
  code === "GR" || code === "EL";

/** An ISO country code, with EL read as GR; null for anything else. */
function isoCountry(code: string | null | undefined): string | null {
  const c = code?.trim().toUpperCase();
  if (!c || !/^[A-Z]{2}$/.test(c)) return null;
  // VIES writes Greece as EL.
  return c === "EL" ? "GR" : c;
}

/**
 * The one reading of a tax ID for saving, finding and myDATA: the bare number
 * and its country. A prefix in the text wins over a given country, which wins
 * over a guess; nine bare digits are Greek only for a Greek organisation.
 */
export function canonicalTaxId(
  raw: string,
  country: string | null | undefined,
  orgCountry: string | null | undefined,
): CanonicalTaxId | null {
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!cleaned) return null;
  const prefix = /^[A-Z]{2}(?=[A-Z0-9])/.exec(cleaned)?.[0];
  const prefixCountry = prefix ? isoCountry(prefix) : null;
  if (prefixCountry && EU_COUNTRY_CODES.has(prefixCountry)) {
    return { number: cleaned.slice(2), country: prefixCountry };
  }
  let result = isoCountry(country);
  if (
    !result &&
    /^\d{9}$/.test(cleaned) &&
    isGreek(orgCountry?.trim().toUpperCase())
  ) {
    result = "GR";
  }
  return { number: cleaned, country: result };
}

/**
 * What names one taxpayer in an idempotency key: the country and bare number
 * when the text is readable, else the text itself, trimmed and upper-cased, so
 * two different unreadable numbers never share a key.
 */
export function taxIdKey(
  raw: string,
  country: string | null | undefined,
): string {
  const taxId = canonicalTaxId(raw, country, null);
  return taxId
    ? `${taxId.country ?? ""}\n${taxId.number}`
    : `raw\n${(country ?? "").trim().toUpperCase()}\n${raw.trim().toUpperCase()}`;
}

/** The number as people write it: the EU prefix of its country (EL for GR) in front. */
export function taxIdDisplay(
  number: string,
  country: string | null | undefined,
): string {
  const c = isoCountry(country);
  if (!c || !EU_COUNTRY_CODES.has(c)) return number;
  return (c === "GR" ? "EL" : c) + number;
}

/**
 * A tax ID with its country as the text snapshots on documents keep: the
 * number with its EU prefix. "811111111" of a German party and "DE811111111"
 * give the same text, so they are the same party.
 */
export function taxIdText(
  raw: string,
  country: string | null | undefined,
): string {
  const id = canonicalTaxId(raw, country, null);
  return id ? taxIdDisplay(id.number, id.country) : "";
}
