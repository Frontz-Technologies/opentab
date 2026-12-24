/**
 * Folds Greek capitals to Latin so `ΤΠΥ 12` (Greek) and `TPY 12` (Latin) match,
 * for look-alikes (Τ is T) and transliterations (Π is P). Look-alike wins where
 * both apply. A false match is harmless: decide.ts also checks tax ID and
 * total.
 */
const GREEK_TO_LATIN: Record<string, string> = {
  Α: "A",
  Β: "B",
  Γ: "G",
  Δ: "D",
  Ε: "E",
  Ζ: "Z",
  Η: "H",
  Θ: "TH",
  Ι: "I",
  Κ: "K",
  Λ: "L",
  Μ: "M",
  Ν: "N",
  Ξ: "KS",
  Ο: "O",
  Π: "P",
  Ρ: "P",
  Σ: "S",
  Τ: "T",
  Υ: "Y",
  Φ: "F",
  Χ: "X",
  Ψ: "PS",
  Ω: "O",
};

const GREEK_LETTERS = new RegExp(
  `[${Object.keys(GREEK_TO_LATIN).join("")}]`,
  "g",
);

import { readableTaxText } from "@/lib/contacts";

/**
 * Normalises a document number for matching; "" means no number. Strip zeros
 * before separators: A-001/0002 becomes A12, not A10002.
 */
export function normalizeDocumentNumber(raw: string): string {
  return raw
    .trim()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(GREEK_LETTERS, (letter) => GREEK_TO_LATIN[letter])
    .replace(/\d+/g, (run) => run.replace(/^0+/, ""))
    .replace(/[\s\-/.]/g, "");
}

/**
 * Tax ID prefixes that mean this org's own country. Greece writes EL on VAT
 * numbers but GR is common, so both count. Empty when the country is unknown:
 * nothing is stripped.
 */
export function ownTaxIdPrefixes(
  countryCode: string | null | undefined,
): string[] {
  const code = countryCode?.trim().toUpperCase();
  if (!code || !/^[A-Z]{2}$/.test(code)) return [];
  return code === "GR" || code === "EL" ? ["EL", "GR"] : [code];
}

/**
 * The key a party's tax ID has on a document identity: the normalised ID when
 * it can be read, "" when the text is blank, else the text as written. "None
 * stated" and "stated but unreadable" are different states: the second is never
 * a match (see `hasTaxId`), and the text stays for a person to read.
 */
export function partyTaxIdKey(
  raw: string,
  orgCountryCode: string | null | undefined,
): string {
  return normalizeTaxId(raw, orgCountryCode) || raw.trim();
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
