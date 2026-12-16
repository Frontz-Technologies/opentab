import type { InsightCard, InsightContext } from "./types";
import { revenueTrendInsight } from "./revenue-trend";
import { overdueInvoicesInsight } from "./overdue-invoices";
import { vatFilingInsight } from "./vat-filing";
import { expenseSpikeInsight } from "./expense-spike";
import { topClientInsight } from "./top-client";

export type { InsightCard, InsightContext };

const generators: Array<(ctx: InsightContext) => InsightCard | null> = [
  revenueTrendInsight,
  overdueInvoicesInsight,
  vatFilingInsight,
  expenseSpikeInsight,
  topClientInsight,
];

const typePriority: Record<InsightCard["type"], number> = {
  risk: 0,
  info: 1,
  success: 2,
};

export function generateInsights(ctx: InsightContext): InsightCard[] {
  return generators
    .map((gen) => gen(ctx))
    .filter((card): card is InsightCard => card !== null)
    .sort((a, b) => typePriority[a.type] - typePriority[b.type]);
}
