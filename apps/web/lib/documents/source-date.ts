import { sql } from "drizzle-orm";
import { inboundDocuments } from "@opentab/db/schema";

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/**
 * The day a stored record counts in. A read record has its document date. A
 * mailbox file nobody could read has none, so it counts in the month the mail
 * came, else the day it was fetched. The JSON part is checked against a date
 * pattern, so a bad stored value cannot fail the query.
 */
export const sourceDateSql = sql<string>`coalesce(${inboundDocuments.issueDate}, case when ${inboundDocuments.rawPayloadJson} #>> '{mail,date}' ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' then (${inboundDocuments.rawPayloadJson} #>> '{mail,date}')::date end, ${inboundDocuments.fetchedAt}::date)`;

/** The same day in code, for one row. */
export function effectiveSourceDate(row: {
  issueDate: string | null;
  rawPayloadJson: unknown;
  fetchedAt: Date | null;
}): string {
  if (row.issueDate) return row.issueDate;
  const mail = (row.rawPayloadJson as { mail?: { date?: unknown } } | null)
    ?.mail?.date;
  if (typeof mail === "string" && DAY.test(mail)) return mail;
  return (row.fetchedAt ?? new Date()).toISOString().slice(0, 10);
}

/**
 * True for a record whose day is only a guess: no document date and no valid
 * mail date, so `sourceDateSql` falls back to the fetch day.
 */
export const undatedSourceSql = sql<boolean>`(${inboundDocuments.issueDate} is null and (${inboundDocuments.rawPayloadJson} #>> '{mail,date}' is null or ${inboundDocuments.rawPayloadJson} #>> '{mail,date}' !~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'))`;
