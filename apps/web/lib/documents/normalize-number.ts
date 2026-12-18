/**
 * Greek capitals folded to Latin so `ΤΠΥ 12` (Greek letters) and `TPY 12`
 * (Latin letters) match. One table covers both ways people type a series:
 * look-alikes (Τ looks like T, Ρ like P) and transliterations (Π is P,
 * Σ is S). Where a letter has both readings the look-alike wins, so the
 * result is stable. A false match between two different series is harmless:
 * `decide.ts` also requires the same tax ID and total before it links.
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
 * Normalises a document number for matching: trim, drop accents, uppercase,
 * fold Greek capitals to Latin, strip leading zeros from every digit run,
 * then drop spaces, dashes, slashes and dots. `TPY 0012`, `TPY12` and
 * `ΤΠΥ 12` normalise equal. A number made only of zeros or separators
 * returns `""`, which callers must treat as "no number".
 *
 * Zeros are stripped before separators are removed so `A-001/0002` becomes
 * `A12`, not `A10002`.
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
 * Tax ID prefixes that mean "this organisation's own country". Greece writes
 * `EL` on VAT numbers but `GR` is common, so both count. Empty when the
 * country is unknown: nothing is stripped then.
 */
export function ownTaxIdPrefixes(
  countryCode: string | null | undefined,
): string[] {
  const code = countryCode?.trim().toUpperCase();
  if (!code || !/^[A-Z]{2}$/.test(code)) return [];
  return code === "GR" || code === "EL" ? ["EL", "GR"] : [code];
}

/**
 * Uppercase a tax ID, drop everything but letters and digits, and drop the
 * organisation's own country prefix, so for a Greek organisation
 * `EL 123456789`, `GR123456789` and `123456789` are equal. A bare number is
 * domestic. A foreign prefix stays, so `DE123456789` never equals
 * `123456789`. `tax-id-sql.ts` applies the same steps in SQL; keep the two in step.
 */
export function normalizeTaxId(
  raw: string,
  orgCountryCode: string | null | undefined,
): string {
  const id = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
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
