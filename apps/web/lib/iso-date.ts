/**
 * Add whole days to a YYYY-MM-DD calendar date. Pure UTC arithmetic, so the
 * result never shifts across a daylight-saving change. Imports nothing, so
 * client components can use it. An empty or malformed date gives "", so a
 * cleared date field never throws.
 */
export function addDaysIso(iso: string, days: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
