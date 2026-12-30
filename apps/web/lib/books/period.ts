import {
  and,
  desc,
  eq,
  gte,
  isNull,
  lte,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { fiscalPeriods, users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { PeriodClosedError, PeriodOverlapError } from "./errors";

/**
 * The organisation's period lock, held until the transaction ends. Writers take
 * it shared; closing and reopening take it exclusive (the key
 * `lockOrgWork(db, "fiscal_period", orgId)` builds), so they wait for the writes
 * in flight and two closes cannot both pass the overlap check.
 */
export async function lockPeriods(
  db: Db,
  orgId: string,
  mode: "shared" | "exclusive",
): Promise<void> {
  const key = sql`hashtextextended(${`fiscal_period:${orgId}`}, 0)`;
  await db.execute(
    mode === "shared"
      ? sql`select pg_advisory_xact_lock_shared(${key})`
      : sql`select pg_advisory_xact_lock(${key})`,
  );
}

/** The closed periods of the organisation that contain this date (a column or a YYYY-MM-DD value). */
export function closedPeriodsOn(
  orgId: string,
  date: string | AnyColumn,
): SQL | undefined {
  return and(
    eq(fiscalPeriods.orgId, orgId),
    isNull(fiscalPeriods.reopenedAt),
    lte(fiscalPeriods.startsOn, date as string),
    gte(fiscalPeriods.endsOn, date as string),
  );
}

/**
 * Throws PeriodClosedError when any of the dates (YYYY-MM-DD) lies in a closed
 * period of the organisation. Both ends of a period are inside it.
 *
 * Which dates: only the date of the record being written (document issue date,
 * credit note date, paid_on), never the date of a document it points to: an
 * invoice of a closed year can still be paid and credited.
 *
 * Race with closing: this takes the period lock shared (`lockPeriods`), so a
 * write that passed the check commits before a close can start.
 */
export async function assertPeriodOpen(
  db: Db,
  orgId: string,
  dates: (string | null | undefined)[],
): Promise<void> {
  const set = [...new Set(dates.filter((d): d is string => !!d))];
  if (set.length === 0) return;
  await lockPeriods(db, orgId, "shared");
  const [hit] = await db
    .select({ startsOn: fiscalPeriods.startsOn, endsOn: fiscalPeriods.endsOn })
    .from(fiscalPeriods)
    .where(or(...set.map((d) => closedPeriodsOn(orgId, d))))
    .limit(1);
  if (!hit) return;
  const date = set.find((d) => d >= hit.startsOn && d <= hit.endsOn) ?? set[0];
  throw new PeriodClosedError(date, hit.startsOn, hit.endsOn);
}

/** A period as a screen shows it; `closed` is false after a reopen. */
export type Period = {
  id: string;
  startsOn: string;
  endsOn: string;
  closed: boolean;
  closedAt: string;
  /** A name; null when that user was deleted. */
  closedBy: string | null;
  reopenedAt: string | null;
  reopenedBy: string | null;
};

const toPeriod = (
  row: typeof fiscalPeriods.$inferSelect,
  names: { closedBy?: string | null; reopenedBy?: string | null } = {},
): Period => ({
  id: row.id,
  startsOn: row.startsOn,
  endsOn: row.endsOn,
  closed: row.reopenedAt === null,
  closedAt: row.closedAt.toISOString(),
  closedBy: names.closedBy ?? null,
  reopenedAt: row.reopenedAt?.toISOString() ?? null,
  reopenedBy: names.reopenedBy ?? null,
});

/** Every period of the organisation, the latest first. */
export async function listPeriods(db: Db, orgId: string): Promise<Period[]> {
  const closer = alias(users, "closer");
  const reopener = alias(users, "reopener");
  const rows = await db
    .select({
      period: fiscalPeriods,
      closedBy: closer.name,
      reopenedBy: reopener.name,
    })
    .from(fiscalPeriods)
    .leftJoin(closer, eq(closer.id, fiscalPeriods.closedByUserId))
    .leftJoin(reopener, eq(reopener.id, fiscalPeriods.reopenedByUserId))
    .where(eq(fiscalPeriods.orgId, orgId))
    .orderBy(desc(fiscalPeriods.startsOn), desc(fiscalPeriods.createdAt));
  return rows.map((r) => toPeriod(r.period, r));
}

/**
 * Closes a period, both ends inside it. Run it in a transaction. Throws
 * PeriodOverlapError when it shares a day with a closed period. Reopened
 * periods stay as history.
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
  await lockPeriods(db, orgId, "exclusive");
  const [taken] = await db
    .select({ id: fiscalPeriods.id })
    .from(fiscalPeriods)
    .where(
      and(
        eq(fiscalPeriods.orgId, orgId),
        isNull(fiscalPeriods.reopenedAt),
        lte(fiscalPeriods.startsOn, endsOn),
        gte(fiscalPeriods.endsOn, startsOn),
      ),
    )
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
  input: { orgId: string; userId: string | null; id: string; now: Date },
): Promise<Period | "not_found" | "not_closed"> {
  await lockPeriods(db, input.orgId, "exclusive");
  const where = and(
    eq(fiscalPeriods.orgId, input.orgId),
    eq(fiscalPeriods.id, input.id),
  );
  const [found] = await db.select().from(fiscalPeriods).where(where);
  if (!found) return "not_found";
  if (found.reopenedAt !== null) return "not_closed";
  const [row] = await db
    .update(fiscalPeriods)
    .set({
      reopenedAt: input.now,
      reopenedByUserId: input.userId,
    })
    .where(where)
    .returning();
  return toPeriod(row);
}
