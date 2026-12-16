import { sql } from "drizzle-orm";

/**
 * The database clock as a UTC wall time. The share and package timestamp
 * columns have no time zone, and Drizzle reads and writes them as UTC, so
 * every share timestamp is written and compared with this one expression,
 * never with the app server's `new Date()` and never with a bare `now()`
 * (which would shift by the session's time zone).
 */
export const dbNow = sql`(now() AT TIME ZONE 'UTC')`;

/** The database clock plus a number of seconds, as a UTC wall time. */
export function dbNowPlusSeconds(seconds: number) {
  return sql`((now() AT TIME ZONE 'UTC') + make_interval(secs => ${seconds}::double precision))`;
}
