/**
 * Percent change with one decimal; null when previous is missing, zero or
 * negative: a percentage of nothing, or of a loss, says nothing.
 */
export function percentChange(
  current: number,
  previous: number | null,
): number | null {
  if (previous === null || previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}
