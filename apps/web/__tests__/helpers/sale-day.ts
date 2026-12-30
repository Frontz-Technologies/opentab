import type { Db } from "@opentab/db";
import { getRevenue, getOutstanding, getVatPosition } from "@/lib/reports";
import { ORG } from "./capability-fixtures";

// The day both sale-switch-day files tell, on one clock: 2026-12-30T10:00:00Z.
export const START = new Date("2026-12-01T00:00:00Z");
export const END = new Date("2026-12-31T00:00:00Z");
export const TODAY = "2026-12-30";

/** The three figures of the day for December, on the given database. */
export async function figures(db: Db) {
  const [revenue, vat, outstanding] = await Promise.all([
    getRevenue(ORG, START, END, db),
    getVatPosition(ORG, START, END, new Map(), db),
    getOutstanding(ORG, db, { today: TODAY }),
  ]);
  return {
    revenue: revenue.total.toFixed(2),
    vat: vat.totalOutput.toFixed(2),
    open: outstanding.total.toFixed(2),
  };
}
