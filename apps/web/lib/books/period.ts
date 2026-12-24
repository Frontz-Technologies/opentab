import { and, eq, gte, isNotNull, lte, or, sql } from "drizzle-orm";
import { fiscalPeriods } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { PeriodClosedError } from "./errors";

/** Issued and booked documents are records the period protects; drafts and quotes are free. */
export const isRecordStatus = (status: string): boolean =>
  status === "issued" || status === "booked";

/**
 * Throws PeriodClosedError when any of the dates (YYYY-MM-DD) lies in a closed
 * period of the organisation. Both ends of a period are inside it.
 *
 * Which dates: only the date of the record being written (document issue date,
 * credit note date, paid_on), never the date of a document it points to: an
 * invoice of a closed year can still be paid and credited.
 *
 * Race with closing: this takes the organisation's `fiscal_period` lock in
 * shared mode until the transaction ends; closing a period (or reopening) takes
 * it exclusive with `lockOrgWork(db, "fiscal_period", orgId)`. A write that
 * passed the check therefore commits before the close can start, and a close
 * waits for the writes in flight. The key is the one `lockOrgWork` builds.
 */
export async function assertPeriodOpen(
  db: Db,
  orgId: string,
  dates: (string | null | undefined)[],
): Promise<void> {
  const set = [...new Set(dates.filter((d): d is string => !!d))];
  if (set.length === 0) return;
  await db.execute(
    sql`select pg_advisory_xact_lock_shared(hashtextextended(${`fiscal_period:${orgId}`}, 0))`,
  );
  const [hit] = await db
    .select({ startsOn: fiscalPeriods.startsOn, endsOn: fiscalPeriods.endsOn })
    .from(fiscalPeriods)
    .where(
      and(
        eq(fiscalPeriods.orgId, orgId),
        isNotNull(fiscalPeriods.closedAt),
        or(
          ...set.map((d) =>
            and(lte(fiscalPeriods.startsOn, d), gte(fiscalPeriods.endsOn, d)),
          ),
        ),
      ),
    )
    .limit(1);
  if (!hit) return;
  const date = set.find((d) => d >= hit.startsOn && d <= hit.endsOn) ?? set[0];
  throw new PeriodClosedError(date, hit.startsOn, hit.endsOn);
}
