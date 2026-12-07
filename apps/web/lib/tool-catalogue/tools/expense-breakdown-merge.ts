import type { ExpenseByCategoryRow } from "@/lib/reports";
import { sanitizeUntrusted } from "../sanitize";
import { percentOf, roundMoney } from "./shared";

export type CategoryLine = {
  /** Null for expenses without a category. */
  categoryId: string | null;
  name: string;
  total: number;
  /** The share the report pages show, not recomputed. */
  share: number;
  count: number;
  previousTotal: number;
  deltaAmount: number;
  deltaPercent: number | null;
};

const UNCATEGORISED = "Uncategorised";

function line(
  categoryId: string | null,
  name: string,
  cur: ExpenseByCategoryRow | undefined,
  prev: ExpenseByCategoryRow | undefined,
): CategoryLine {
  const total = roundMoney(cur?.total ?? 0);
  const previousTotal = roundMoney(prev?.total ?? 0);
  return {
    categoryId,
    name,
    total,
    share: cur?.percentage ?? 0,
    count: cur?.count ?? 0,
    previousTotal,
    deltaAmount: roundMoney(total - previousTotal),
    deltaPercent: percentOf(total - previousTotal, previousTotal),
  };
}

/**
 * Joins the category rows of two windows. A category with spend only in the
 * earlier window is kept with total 0. Rows without a category become
 * `uncategorised` (zeros when there are none). `otherTotal` is the sum of the
 * categories cut off by `limit`.
 */
export function mergeCategoryRows(
  current: ExpenseByCategoryRow[],
  previous: ExpenseByCategoryRow[],
  limit: number,
): {
  categories: CategoryLine[];
  uncategorised: CategoryLine;
  otherTotal: number;
} {
  const cur = new Map(current.map((r) => [r.categoryId, r]));
  const prev = new Map(previous.map((r) => [r.categoryId, r]));
  const ids = new Set([...cur.keys(), ...prev.keys()]);

  const all: CategoryLine[] = [];
  for (const id of ids) {
    if (id === "") continue;
    const c = cur.get(id);
    const p = prev.get(id);
    all.push(line(id, sanitizeUntrusted((c ?? p)!.category), c, p));
  }
  all.sort(
    (a, b) =>
      b.total - a.total ||
      a.name.localeCompare(b.name) ||
      (a.categoryId as string).localeCompare(b.categoryId as string),
  );

  return {
    categories: all.slice(0, limit),
    uncategorised: line(null, UNCATEGORISED, cur.get(""), prev.get("")),
    otherTotal: roundMoney(all.slice(limit).reduce((s, r) => s + r.total, 0)),
  };
}
