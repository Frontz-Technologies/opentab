import { sql } from "drizzle-orm";

/** The date filter of a candidate query, or null when the date is unknown. */
export function windowOf(issueDate: string | null, days: number) {
  return issueDate === null
    ? null
    : {
        from: sql`${issueDate}::date - ${days}::int`,
        to: sql`${issueDate}::date + ${days}::int`,
      };
}
