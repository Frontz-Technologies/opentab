/**
 * Change from an earlier figure to a current one, in percent with one
 * decimal. There is none when the earlier figure is missing, zero or
 * negative: a percentage of nothing, or of a loss, says nothing.
 */
export function percentChange(
  current: number,
  previous: number | null,
): number | null {
  if (previous === null || previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}
