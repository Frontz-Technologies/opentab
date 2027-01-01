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
  return (
    raw
      .trim()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toUpperCase()
      .replace(GREEK_LETTERS, (letter) => GREEK_TO_LATIN[letter])
      .replace(/\d+/g, (run) => run.replace(/^0+/, ""))
      // Only letters, their marks and digits tell numbers apart.
      .replace(/[^\p{L}\p{M}\p{N}]/gu, "")
  );
}

/** The number columns of a document; every writer of `number` sets both. */
export function numberColumns(number: string | null | undefined) {
  return {
    number: number ?? null,
    numberKey: number == null ? null : normalizeDocumentNumber(number),
  };
}
