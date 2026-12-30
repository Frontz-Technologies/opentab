import { and, desc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { fiscalPeriods } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { PeriodOverlapError } from "./errors";

/** A period as a screen shows it; `closed` is false after a reopen. */
export type Period = {
  id: string;
  startsOn: string;
  endsOn: string;
  closed: boolean;
};

const toPeriod = (row: typeof fiscalPeriods.$inferSelect): Period => ({
  id: row.id,
  startsOn: row.startsOn,
  endsOn: row.endsOn,
  closed: row.closedAt !== null,
});

/**
 * The exclusive half of the lock `assertPeriodOpen` takes shared (the key
 * `lockOrgWork(db, "fiscal_period", orgId)` builds): it waits for the writes in
 * flight, and two closes cannot both pass the overlap check.
 */
async function lockPeriods(db: Db, orgId: string): Promise<void> {
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`fiscal_period:${orgId}`}, 0))`,
  );
}

/** Every period of the organisation, the latest first. */
export async function listPeriods(db: Db, orgId: string): Promise<Period[]> {
  const rows = await db
    .select()
    .from(fiscalPeriods)
    .where(eq(fiscalPeriods.orgId, orgId))
    .orderBy(desc(fiscalPeriods.startsOn));
  return rows.map(toPeriod);
}

/**
 * Closes a period, both ends inside it. Run it in a transaction. Throws
 * PeriodOverlapError when it shares a day with a closed period. A reopened
 * period it overlaps is removed, so the list never calls a closed day open.
 */
export async function closePeriod(
  db: Db,
  input: {
    orgId: string;
    userId: string | null;
    startsOn: string;
    endsOn: string;
    now: Date;
  },
): Promise<Period> {
  const { orgId, startsOn, endsOn } = input;
  await lockPeriods(db, orgId);
  const overlapping = and(
    eq(fiscalPeriods.orgId, orgId),
    lte(fiscalPeriods.startsOn, endsOn),
    gte(fiscalPeriods.endsOn, startsOn),
  );
  await db
    .delete(fiscalPeriods)
    .where(and(overlapping, isNull(fiscalPeriods.closedAt)));
  const [taken] = await db
    .select({ id: fiscalPeriods.id })
    .from(fiscalPeriods)
    .where(overlapping)
    .limit(1);
  if (taken) throw new PeriodOverlapError();
  const [row] = await db
    .insert(fiscalPeriods)
    .values({
      orgId,
      startsOn,
      endsOn,
      closedAt: input.now,
      closedByUserId: input.userId,
    })
    .returning();
  return toPeriod(row);
}

/**
 * Opens a closed period again and keeps its row. Run it in a transaction.
 * Returns "not_found" (also for another organisation's id) or "not_closed".
 */
export async function reopenPeriod(
  db: Db,
  input: { orgId: string; id: string },
): Promise<Period | "not_found" | "not_closed"> {
  await lockPeriods(db, input.orgId);
  const where = and(
    eq(fiscalPeriods.orgId, input.orgId),
    eq(fiscalPeriods.id, input.id),
  );
  const [found] = await db.select().from(fiscalPeriods).where(where);
  if (!found) return "not_found";
  if (found.closedAt === null) return "not_closed";
  const [row] = await db
    .update(fiscalPeriods)
    .set({ closedAt: null, closedByUserId: null })
    .where(where)
    .returning();
  return toPeriod(row);
}
