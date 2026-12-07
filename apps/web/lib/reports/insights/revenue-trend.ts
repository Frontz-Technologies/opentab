import type { InsightCard, InsightContext } from "./types";

export function revenueTrendInsight(ctx: InsightContext): InsightCard | null {
  // Half a month of revenue against a whole earlier month always looks like a fall.
  if (ctx.periodUnfinished) return null;
  if (ctx.revenue.previousTotal === null || ctx.revenue.previousTotal === 0)
    return null;
  const change =
    ((ctx.revenue.total - ctx.revenue.previousTotal) /
      ctx.revenue.previousTotal) *
    100;
  if (Math.abs(change) < 10) return null;
  const up = change > 0;
  return {
    id: "revenue-trend",
    type: up ? "success" : "risk",
    icon: up ? "TrendingUp" : "TrendingDown",
    title: up ? "Revenue is up" : "Revenue is down",
    description: `Revenue changed by ${change > 0 ? "+" : ""}${change.toFixed(1)}% compared with the same dates last year.`,
  };
}
