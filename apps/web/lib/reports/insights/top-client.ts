import { clientShare, isPositiveTotal, positiveTotalOf } from "../client-share";
import type { InsightCard, InsightContext } from "./types";

export function topClientInsight(ctx: InsightContext): InsightCard | null {
  // The card says "of your revenue": nothing to say when revenue is not positive.
  if (!isPositiveTotal(ctx.revenue.total)) return null;
  // revenueByClient holds every client, largest first, so the base is whole.
  const top = ctx.revenueByClient[0];
  if (!top) return null;
  const pct = clientShare(
    top.total,
    positiveTotalOf(ctx.revenueByClient.map((c) => c.total)),
  );
  if (pct === null || pct < 50) return null;
  return {
    id: "top-client",
    type: "info",
    icon: "User",
    titleKey: "topClientTitle",
    descriptionKey: "topClientDescription",
    values: { client: top.displayName },
    percent: { percent: pct },
  };
}
