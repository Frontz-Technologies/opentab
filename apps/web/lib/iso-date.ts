/**
 * Adds whole days to a YYYY-MM-DD date via UTC math, so DST never shifts it.
 * Imports nothing, so client components can use it; bad input returns "".
 */
export function addDaysIso(iso: string, days: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * Calendar date (YYYY-MM-DD) of `now` in an IANA time zone. An invalid
 * zone falls back to UTC.
 */
export function todayInZone(now: Date, timeZone: string): string {
  const format = (tz: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  try {
    return format(timeZone);
  } catch (e) {
    if (e instanceof RangeError) return format("UTC");
    throw e;
  }
}

/** The zone as the runtime lists it; null for anything else, offsets included. */
export function canonicalTimeZone(zone: string): string | null {
  let name: string;
  try {
    const format = new Intl.DateTimeFormat("en", { timeZone: zone });
    name = format.resolvedOptions().timeZone;
  } catch {
    return null;
  }
  return name === "UTC" || Intl.supportedValuesOf("timeZone").includes(name)
    ? name
    : null;
}
