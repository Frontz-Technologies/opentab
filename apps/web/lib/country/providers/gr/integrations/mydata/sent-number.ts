/**
 * How OpenTab writes a document number to myDATA: the series is the number
 * without its digits at the end, `aa` is the whole number. Trimmed, because the
 * reader of the answer trims too.
 */
export function sentNumber(
  kind: string,
  number: string,
): { series: string; aa: string } {
  const series = number.replace(/[-\d]+$/, "").trim();
  return {
    series: series || (kind === "credit_note" ? "CN" : "INV"),
    aa: number.trim(),
  };
}
