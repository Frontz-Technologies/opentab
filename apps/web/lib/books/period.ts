import { and, eq, gte, isNotNull, lte, or } from "drizzle-orm";
import { fiscalPeriods } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { PeriodClosedError } from "./errors";

/**
 * Throws PeriodClosedError when any of the dates (YYYY-MM-DD) lies in a closed
 * period of the organisation. Both ends of a period are inside it.
 */
export async function assertPeriodOpen(
  db: Db,
  orgId: string,
  dates: (string | null | undefined)[],
): Promise<void> {
  const set = [...new Set(dates.filter((d): d is string => !!d))];
  if (set.length === 0) return;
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
