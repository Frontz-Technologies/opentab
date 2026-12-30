import { sql } from "drizzle-orm";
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

/** Row counts of the old sale tables, for the "they hold no row" check. */
export async function oldSaleTableCounts(db: Db) {
  const result = (await db.execute(sql`
    select
      (select count(*) from invoice where org_id = ${ORG})::int as invoices,
      (select count(*) from invoice_item ii
        join invoice i on i.id = ii.invoice_id
        where i.org_id = ${ORG})::int as items,
      (select count(*) from credit_note where org_id = ${ORG})::int as notes,
      (select count(*) from credit_note_item ci
        join credit_note c on c.id = ci.credit_note_id
        where c.org_id = ${ORG})::int as note_items
  `)) as unknown;
  const rows = Array.isArray(result)
    ? result
    : ((result as { rows: unknown[] }).rows as unknown[]);
  return rows[0];
}
