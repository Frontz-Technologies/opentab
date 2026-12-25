import { EU_COUNTRY_CODES } from "@/lib/utils";
import { fitsVatFormat } from "./vat-format";

export interface CanonicalTaxId {
  /** Bare: upper case letters and digits, no country prefix. */
  number: string;
  country: string | null;
}

const isGreek = (code: string | null | undefined) =>
  code === "GR" || code === "EL";

/** An ISO country code, with EL read as GR; null for anything else. */
export function isoCountry(code: string | null | undefined): string | null {
  const c = code?.trim().toUpperCase();
  if (!c || !/^[A-Z]{2}$/.test(c)) return null;
  // VIES writes Greece as EL.
  return c === "EL" ? "GR" : c;
}

/**
 * Greek capitals that look like a Latin letter, as people type them on a Greek
 * keyboard, and the Latin letter each one reads as (position by position).
 */
export const LOOK_ALIKE_GREEK = "ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ";
export const LOOK_ALIKE_LATIN = "ABEZHIKMNOPTYX";

/**
 * What may separate the groups of a tax ID, as a regular expression character
 * class: every Unicode space, dash and zero-width character, and the usual
 * punctuation. Written with escapes so JavaScript and PostgreSQL read it alike.
 */
export const TAX_ID_SEPARATORS =
  "[ \\t\\r\\n\\u00a0\\u00ad\\u1680\\u180e\\u2000-\\u200f\\u2010-\\u2015\\u2028-\\u202f\\u205f-\\u2064\\u2212\\u3000\\ufeff.,;:/_()-]";

/** The label some people write in front: ΑΦΜ (Greek or Latin letters) or AFM, either case. */
export const TAX_ID_LABEL = "^[ΑAαa][ΦFφf][ΜMμm]";

/** A leading Greek "ΕΛ" is the VAT prefix EL, whichever script each letter is in. */
export const TAX_ID_GREEK_PREFIX = "^[ΕEεe][ΛLλl]";

/** Longer text is no tax ID; checked before any other step so reading stays linear and cheap. */
export const TAX_ID_MAX_LENGTH = 100;

/** Prefixes outside the EU that name a country, VAT-style, and the country they name. */
const OTHER_PREFIX_COUNTRY: Record<string, string> = { GB: "GB", XI: "XI" };

/** Countries whose numbers are written with a prefix: the EU and the United Kingdom. */
const PREFIXED = new Set([...EU_COUNTRY_CODES, "GB", "XI"]);

/**
 * The text with separators removed and look-alike letters read as Latin, or
 * null when it is not a tax ID: something else is left (a letter that is not a
 * look-alike, a symbol) or there is no digit. Such text is never shortened to
 * what could be read. Everything that matches tax IDs reads through this one
 * rule: `normalizeTaxId` and its SQL version in `lib/documents` mirror it.
 */
export function readableTaxText(raw: string): string | null {
  if (raw.length > TAX_ID_MAX_LENGTH) return null;
  const folded = raw
    .replace(new RegExp(TAX_ID_SEPARATORS, "g"), "")
    .replace(new RegExp(TAX_ID_LABEL), "")
    .replace(new RegExp(TAX_ID_GREEK_PREFIX), "EL")
    .toUpperCase()
    .replace(/[Α-Ω]/g, (c) => {
      const i = LOOK_ALIKE_GREEK.indexOf(c);
      return i < 0 ? c : LOOK_ALIKE_LATIN[i];
    });
  return /^[A-Z0-9]+$/.test(folded) && /[0-9]/.test(folded) ? folded : null;
}

/**
 * The one reading of a tax ID for saving, finding and myDATA: the bare number
 * and its country. A prefix in the text wins over a given country (unless the
 * rest does not fit that prefix country's VAT format), which wins over a guess; nine bare digits are Greek only for a Greek organisation.
 */
export function canonicalTaxId(
  raw: string,
  country: string | null | undefined,
  orgCountry: string | null | undefined,
): CanonicalTaxId | null {
  const cleaned = readableTaxText(raw);
  if (!cleaned) return null;
  // A Swiss number is written CHE-…, the letters are part of it.
  if (/^CHE\d/.test(cleaned)) return { number: cleaned, country: "CH" };
  const prefix = /^[A-Z]{2}(?=[A-Z0-9])/.exec(cleaned)?.[0];
  const prefixCountry = prefix ? isoCountry(prefix) : null;
  const stated = isoCountry(country);
  const named =
    prefixCountry && EU_COUNTRY_CODES.has(prefixCountry)
      ? prefixCountry
      : prefix
        ? OTHER_PREFIX_COUNTRY[prefix]
        : undefined;
  // Another country was stated: the letters are a prefix only if the rest fits
  // their country's VAT format, else they belong to the number (FRRMRA80A01H501X, Italy).
  if (
    named &&
    (!stated || stated === named || fitsVatFormat(named, cleaned.slice(2)))
  ) {
    return { number: cleaned.slice(2), country: named };
  }
  let result = stated;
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

/**
 * The number as people write it: the prefix of its country (EL for GR) in
 * front, only when that country is not the organisation's own. A Greek
 * organisation's Greek client shows the bare number; a German one shows DE.
 */
export function taxIdDisplay(
  number: string,
  country: string | null | undefined,
  orgCountry?: string | null,
): string {
  const c = isoCountry(country);
  if (!c || !PREFIXED.has(c) || c === isoCountry(orgCountry)) return number;
  return (c === "GR" ? "EL" : c) + number;
}

/**
 * A tax ID with its country as the text snapshots on documents keep: the
 * number with its country's prefix, unless that is the organisation's own
 * country. "811111111" of a German party and "DE811111111" give the same
 * text, so they are the same party. Text that cannot be read
 * stays as it is written.
 */
export function taxIdText(
  raw: string,
  country: string | null | undefined,
  orgCountry?: string | null,
): string {
  const id = canonicalTaxId(raw, country, orgCountry);
  if (id) return taxIdDisplay(id.number, id.country, orgCountry);
  // Text that cannot be read stays as the document has it, the country beside it.
  const text = raw.trim();
  const c = isoCountry(country);
  return text && c ? `${text} (${c})` : text;
}
