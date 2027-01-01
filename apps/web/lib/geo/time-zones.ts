// A test compares this with each country provider's `defaultTimeZone`.
const ZONES: Record<string, string> = { GR: "Europe/Athens" };

/** A country's time zone, UTC where none is listed. */
export const countryZone = (code: string): string => ZONES[code] ?? "UTC";
