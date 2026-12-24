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
 * Uppercases a tax ID, keeps only letters and digits, and drops the org's own
 * country prefix: for a Greek org EL 123456789, GR123456789 and 123456789 are
 * equal, and ESB12345678 is B12345678. A foreign prefix stays, so DE123456789 never equals 123456789.
 * tax-id-sql.ts applies the same steps in SQL; keep the two in step.
 */
export function normalizeTaxId(
  raw: string,
  orgCountryCode: string | null | undefined,
): string {
  const id = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const prefixes = ownTaxIdPrefixes(orgCountryCode);
  if (prefixes.length === 0) return id;
  return id.replace(new RegExp(`^(${prefixes.join("|")})(?=[A-Z]?[0-9])`), "");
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
