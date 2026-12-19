import { sql } from "drizzle-orm";
import { inboundDocuments } from "@opentab/db/schema";

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const MAIL_DATE = sql`(${inboundDocuments.rawPayloadJson} #>> '{mail,date}')`;

/**
 * True when the stored mail date is a real calendar day. Guards the ::date cast
 * that follows from failing the query.
 */
const realMailDateSql = sql<boolean>`(case
  when ${MAIL_DATE} ~ '^(?!0000)[0-9]{4}-(0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])$' then true
  when ${MAIL_DATE} ~ '^(?!0000)[0-9]{4}-(0[469]|11)-(0[1-9]|[12][0-9]|30)$' then true
  when ${MAIL_DATE} ~ '^(?!0000)[0-9]{4}-02-(0[1-9]|1[0-9]|2[0-8])$' then true
  when ${MAIL_DATE} ~ '^(?!0000)[0-9]{4}-02-29$' then (
    (substr(${MAIL_DATE}, 1, 4)::int % 4 = 0 and substr(${MAIL_DATE}, 1, 4)::int % 100 <> 0)
    or substr(${MAIL_DATE}, 1, 4)::int % 400 = 0)
  else false end)`;

/**
 * Day a record counts in: document date, else mail date, else fetch date. Mail
 * date is validated as a real day so bad values cannot fail the query.
 */
export const sourceDateSql = sql<string>`coalesce(${inboundDocuments.issueDate}, case when ${realMailDateSql} then (${MAIL_DATE})::date end, ${inboundDocuments.fetchedAt}::date)`;

/** A `YYYY-MM-DD` text that is a real calendar day. */
function isRealDay(value: string): boolean {
  if (!DAY.test(value) || value.startsWith("0000")) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** The same day in code, for one row. */
export function effectiveSourceDate(row: {
  issueDate: string | null;
  rawPayloadJson: unknown;
  fetchedAt: Date | null;
}): string {
  if (row.issueDate) return row.issueDate;
  const mail = (row.rawPayloadJson as { mail?: { date?: unknown } } | null)
    ?.mail?.date;
  if (typeof mail === "string" && isRealDay(mail)) return mail;
  return (row.fetchedAt ?? new Date()).toISOString().slice(0, 10);
}

/**
 * True for a record whose day is only a guess: no document date and no valid
 * mail date, so `sourceDateSql` falls back to the fetch day.
 */
export const undatedSourceSql = sql<boolean>`(${inboundDocuments.issueDate} is null and not ${realMailDateSql})`;
