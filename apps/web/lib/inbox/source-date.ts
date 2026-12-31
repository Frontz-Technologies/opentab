import { sql } from "drizzle-orm";
import { inboxItems } from "@opentab/db/schema";

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const MAIL_DATE = sql`(${inboxItems.rawPayloadJson} #>> '{mail,date}')`;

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
export const sourceDateSql = sql<string>`coalesce(${inboxItems.issueDate}, case when ${realMailDateSql} then (${MAIL_DATE})::date end, ${inboxItems.fetchedAt}::date)`;

/** A `YYYY-MM-DD` text that is a real calendar day. */
function isRealDay(value: string): boolean {
  if (!DAY.test(value) || value.startsWith("0000")) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** What a record's day is: printed on the document, its mail's, or the fetch. */
export type DateBasis = "document" | "mail" | "fetched";

type DatedSource = {
  issueDate: string | null;
  rawPayloadJson: unknown;
  fetchedAt: Date | null;
};

/** The same day in code, for one row, with what it is. */
export function datedSource(row: DatedSource): {
  date: string;
  basis: DateBasis;
} {
  if (row.issueDate) return { date: row.issueDate, basis: "document" };
  const mail = (row.rawPayloadJson as { mail?: { date?: unknown } } | null)
    ?.mail?.date;
  if (typeof mail === "string" && isRealDay(mail)) {
    return { date: mail, basis: "mail" };
  }
  const fetched = (row.fetchedAt ?? new Date()).toISOString().slice(0, 10);
  return { date: fetched, basis: "fetched" };
}

export const effectiveSourceDate = (row: DatedSource): string =>
  datedSource(row).date;

/**
 * True for a record whose day is only a guess: no document date and no valid
 * mail date, so `sourceDateSql` falls back to the fetch day.
 */
export const undatedSourceSql = sql<boolean>`(${inboxItems.issueDate} is null and not ${realMailDateSql})`;
