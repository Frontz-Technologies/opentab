import { normalizeDocumentNumber } from "@/lib/books";
import { readableTaxText } from "@/lib/contacts";

/**
 * Whether two numbers are written in parts that differ, as "1/12" and "11/2":
 * their matching form is one, the documents are not.
 */
export function otherParts(a: string, b: string): boolean {
  const parts = (raw: string) =>
    (raw.match(/\p{Nd}+/gu) ?? []).map((run) => run.replace(/^0+/, ""));
  const [x, y] = [parts(a), parts(b)];
  return x.length > 1 && y.length > 1 && x.join("/") !== y.join("/");
}

/** Whether two numbers are one, however spaced or written. "-" and "000" are none. */
export function sameNumber(a: string, b: string): boolean {
  const key = normalizeDocumentNumber(a);
  return !!key && key === normalizeDocumentNumber(b) && !otherParts(a, b);
}

/**
 * Tax ID prefixes that mean this org's own country. Greece writes EL on VAT
 * numbers but GR is common, so both count. Empty when the country is unknown:
 * nothing is stripped.
 */
function ownTaxIdPrefixes(countryCode: string | null | undefined): string[] {
  const code = countryCode?.trim().toUpperCase();
  if (!code || !/^[A-Z]{2}$/.test(code)) return [];
  return code === "GR" || code === "EL" ? ["EL", "GR"] : [code];
}

/** True for a key that names a taxpayer: not blank, not text that could not be read. */
export function hasTaxId(key: string): boolean {
  return key !== "" && readableTaxText(key) !== null;
}

/** Two keys name one party: both blank (nothing stated on either side), or both readable and equal. */
export function sameTaxId(a: string, b: string): boolean {
  return (a === "" && b === "") || (hasTaxId(a) && a === b);
}

/**
 * Reads a tax ID the way `canonicalTaxId` does ("" when it cannot be read:
 * an empty key matches nothing), and drops the org's own
 * country prefix: for a Greek org EL 123456789, GR123456789 and 123456789 are
 * equal. A foreign prefix stays, so DE123456789 never equals 123456789.
 * tax-id-sql.ts applies the same steps in SQL; keep the two in step.
 */
export function normalizeTaxId(
  raw: string,
  orgCountryCode: string | null | undefined,
): string {
  const id = readableTaxText(raw);
  if (!id) return "";
  const prefixes = ownTaxIdPrefixes(orgCountryCode);
  if (prefixes.length === 0) return id;
  return id.replace(new RegExp(`^(${prefixes.join("|")})(?=[0-9])`), "");
}

/** Lower case, accents, dots and apostrophes gone, other punctuation a space, spaces collapsed. */
export function normalizeSupplierName(raw: string): string {
  return (
    raw
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      // S.A. and SA are the same name; other punctuation separates words.
      .replace(/[.'\u2019]/g, "")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
  );
}

/**
 * The key by which two contact names are one name: accents, capitals and runs
 * of spaces do not count; punctuation and legal suffixes do. Only the marks
 * U+0300 to U+036F go. Vowel signs of Indic scripts stay, but й is и, ї is і
 * and ё is е. Upper
 * case after lower case settles the final sigma, ß and dotless i. Not the
 * assistant's search (`foldSearchText`), which finds words inside a name.
 */
export function contactNameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .toUpperCase()
    .normalize("NFC")
    .trim()
    .replace(/\s+/g, " ");
}
