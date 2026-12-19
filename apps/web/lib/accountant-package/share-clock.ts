import { sql } from "drizzle-orm";

/**
 * Database clock as UTC wall time. Timestamp columns have no time zone and
 * Drizzle reads and writes them as UTC, so never use new Date() or bare now()
 * (shifts by the session time zone).
 */
export const dbNow = sql`(now() AT TIME ZONE 'UTC')`;

/** The database clock plus a number of seconds, as a UTC wall time. */
export function dbNowPlusSeconds(seconds: number) {
  return sql`((now() AT TIME ZONE 'UTC') + make_interval(secs => ${seconds}::double precision))`;
}
