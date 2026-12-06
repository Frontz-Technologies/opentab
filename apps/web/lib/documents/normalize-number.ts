/**
 * Normalises a document number for matching: trim, uppercase, strip leading
 * zeros from every digit run, then drop spaces, dashes, slashes and dots.
 * `TPY 0012` and `TPY12` normalise equal. A number made only of zeros or
 * separators returns `""`, which callers must treat as "no number".
 *
 * Zeros are stripped before separators are removed so `A-001/0002` becomes
 * `A12`, not `A10002`.
 */
export function normalizeDocumentNumber(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/\d+/g, (run) => run.replace(/^0+/, ""))
    .replace(/[\s\-/.]/g, "");
}

/** Uppercase and drop everything but letters and digits from a tax ID. */
export function normalizeTaxId(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}
