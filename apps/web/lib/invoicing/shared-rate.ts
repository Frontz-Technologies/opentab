/**
 * The one VAT rate every line has, as the first line wrote it, or null when
 * there are no lines, a line has no readable rate, or two lines differ. Rates
 * are compared as numbers: "24.00" and "24" are the same.
 */
export function sharedRate(lines: { taxRate: string }[]): string | null {
  const first = lines[0]?.taxRate;
  if (first === undefined || first.trim() === "") return null;
  const value = Number(first);
  if (!Number.isFinite(value)) return null;
  const same = lines.every(
    (l) => l.taxRate.trim() !== "" && Number(l.taxRate) === value,
  );
  return same ? String(value) : null;
}
