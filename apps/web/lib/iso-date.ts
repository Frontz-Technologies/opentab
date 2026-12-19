/**
 * Adds whole days to a YYYY-MM-DD date via UTC math, so DST never shifts it.
 * Imports nothing, so client components can use it; bad input returns "".
 */
export function addDaysIso(iso: string, days: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
