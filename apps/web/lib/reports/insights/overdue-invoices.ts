import type { InsightCard, InsightContext } from "./types";

export function overdueInvoicesInsight(
  ctx: InsightContext,
): InsightCard | null {
  if (ctx.outstanding.overdueCount <= 0) return null;
  return {
    id: "overdue-invoices",
    type: "risk",
    icon: "AlertTriangle",
    titleKey: "overdueTitle",
    descriptionKey: "overdueDescription",
    values: { count: ctx.outstanding.overdueCount },
    money: {
      amount: { amount: ctx.outstanding.overdueTotal, currency: ctx.currency },
    },
    action: { labelKey: "overdueAction", href: "/invoices?filter=overdue" },
  };
}
