import { and, between, eq, ne, sql } from "drizzle-orm";
import { EXPENSE_SOURCE, expenses } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { listExceptions } from "./exceptions";
import { SOURCE_RECORD_EXPENSE_SOURCES } from "./expense-source";

/** How many months the scorecard covers, ending with the month of `today`. */
export const SCORECARD_MONTHS = 6;

export type ScorecardMonth = {
  /** "YYYY-MM". */
  month: string;
  /** Expenses dated in the month, recurring ones left out. */
  total: number;
  /** Of those, the ones created from a tax-authority or mailbox record. */
  arrived: number;
  /** `arrived / total`, or `null` when the month has no expenses. */
  share: number | null;
  /** Open exceptions dated in the month, as of today. */
  open: number;
  /** Received documents in the month that still have no file. */
  receivedMissingPdf: number;
  /** The month of `today`: not over yet, so it never counts toward the streak. */
  inProgress: boolean;
};

export type Scorecard = {
  months: ScorecardMonth[];
  /** Open exceptions with no date (open flags): not tied to a month. */
  openFlagsWithoutMonth: number;
  /** Completed months in a row, newest first, that pass the streak rule. */
  streak: number;
};

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * The `count` months ending with the month of `today` (YYYY-MM-DD), oldest
 * first, each with its first and last day. Pure calendar arithmetic.
 */
export function monthWindow(
  today: string,
  count: number = SCORECARD_MONTHS,
): { month: string; from: string; to: string; inProgress: boolean }[] {
  const [year, monthNumber] = today.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const index = year * 12 + (monthNumber - 1) - (count - 1 - i);
    const y = Math.floor(index / 12);
    const m = (index % 12) + 1;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return {
      month: `${y}-${pad(m)}`,
      from: `${y}-${pad(m)}-01`,
      to: `${y}-${pad(m)}-${pad(last)}`,
      inProgress: i === count - 1,
    };
  });
}

/**
 * Completed months in a row, newest first, with at least one expense that
 * arrived by itself and no received document without its file. A month that
 * fails, or has nothing arrived, ends the streak. The month in progress is
 * skipped.
 */
export function computeStreak(months: ScorecardMonth[]): number {
  let streak = 0;
  for (const m of [...months].reverse()) {
    if (m.inProgress) continue;
    if (m.arrived === 0 || m.receivedMissingPdf > 0) break;
    streak += 1;
  }
  return streak;
}

/**
 * How many expense documents arrived by themselves (from myDATA or the
 * mailbox) against how many were entered by the user, per month, plus what is
 * still open. Reads this instance's own database only. `today` is the user's
 * calendar date (YYYY-MM-DD), so the month boundaries follow their zone.
 */
export async function getScorecard(
  orgId: string,
  today: string,
): Promise<Scorecard> {
  const window = monthWindow(today);
  const from = window[0].from;
  const to = window[window.length - 1].to;

  const arrivedSources = sql.join(
    SOURCE_RECORD_EXPENSE_SOURCES.map((s) => sql`${s}`),
    sql`, `,
  );
  const monthKey = sql<string>`to_char(${expenses.expenseDate}::date, 'YYYY-MM')`;
  const [counts, exceptions] = await Promise.all([
    db
      .select({
        month: monthKey,
        total: sql<number>`count(*)::int`,
        arrived: sql<number>`(count(*) filter (where ${expenses.source} in (${arrivedSources})))::int`,
      })
      .from(expenses)
      .where(
        and(
          eq(expenses.orgId, orgId),
          between(expenses.expenseDate, from, to),
          ne(expenses.source, EXPENSE_SOURCE.RECURRING),

        ),
      )
      .groupBy(monthKey),
    listExceptions(orgId, { period: { from, to } }),
  ]);

  const byMonth = new Map(counts.map((c) => [c.month, c]));
  const open = new Map<string, number>();
  const missingPdf = new Map<string, number>();
  let openFlagsWithoutMonth = 0;
  for (const row of exceptions) {
    if (!row.date) {
      openFlagsWithoutMonth += 1;
      continue;
    }
    const key = row.date.slice(0, 7);
    open.set(key, (open.get(key) ?? 0) + 1);
    if (row.kind === "received_missing_pdf") {
      missingPdf.set(key, (missingPdf.get(key) ?? 0) + 1);
    }
  }

  const months = window.map((w): ScorecardMonth => {
    const c = byMonth.get(w.month);
    const total = c?.total ?? 0;
    const arrived = c?.arrived ?? 0;
    return {
      month: w.month,
      total,
      arrived,
      share: total === 0 ? null : arrived / total,
      open: open.get(w.month) ?? 0,
      receivedMissingPdf: missingPdf.get(w.month) ?? 0,
      inProgress: w.inProgress,
    };
  });

  return { months, openFlagsWithoutMonth, streak: computeStreak(months) };
}
