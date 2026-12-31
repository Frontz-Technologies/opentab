import type { ExpenseByCategoryRow } from "./types";

/** The categories largest first, each with its share of the grand total. */
export function withShares(
  rows: Omit<ExpenseByCategoryRow, "percentage">[],
): ExpenseByCategoryRow[] {
  const all = rows.reduce((sum, r) => sum + r.total, 0);
  return [...rows]
    .sort((x, y) => y.total - x.total)
    .map((r) => ({
      ...r,
      percentage: all > 0 ? Math.round((r.total / all) * 1000) / 10 : 0,
    }));
}
