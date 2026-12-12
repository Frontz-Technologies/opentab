/**
 * Add whole days to a YYYY-MM-DD calendar date. Pure UTC arithmetic, so the
 * result never shifts across a daylight-saving change. Imports nothing, so
 * client components can use it.
 */
export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
