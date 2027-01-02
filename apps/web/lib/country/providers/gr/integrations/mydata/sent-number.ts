/**
 * The series is the number without its trailing digits, `aa` the whole number.
 * Trimmed because the answer's reader trims too.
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
