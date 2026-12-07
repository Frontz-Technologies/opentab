import { percentChange } from "../percent-change";
import type { InsightCard, InsightContext } from "./types";

export function cashFlowInsight(ctx: InsightContext): InsightCard | null {
  if (ctx.periodUnfinished) return null;
  const change = percentChange(ctx.revenue.total, ctx.revenue.previousTotal);
  if (change === null) return null;
  if (Math.abs(change) < 15) return null;
  const up = change > 0;
  return {
    id: "cash-flow",
    type: up ? "success" : "risk",
    icon: "Landmark",
    title: up ? "Cash flow improving" : "Cash flow declining",
    description: `Revenue ${up ? "increased" : "decreased"} by ${Math.abs(change).toFixed(1)}% vs the same dates last year.`,
  };
}
