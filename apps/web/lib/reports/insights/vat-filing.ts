import type { InsightCard, InsightContext } from "./types";
import { getCountryProvider } from "@/lib/country";

const DAY_MS = 86_400_000;

/**
 * Reminds that the calendar quarter, the VAT period used here, is about to
 * end. Says only how many days are left: no VAT amount.
 */
export function vatFilingInsight(ctx: InsightContext): InsightCard | null {
  const provider = getCountryProvider(ctx.countryCode);
  if (!provider.capabilities.vatReport) return null;
  const [y, m, d] = ctx.today.split("-").map(Number);
  // Day 0 of the month after the quarter's last month is that month's last day.
  const quarterEnd = Date.UTC(y, Math.floor((m - 1) / 3) * 3 + 3, 0);
  const daysUntil = Math.round((quarterEnd - Date.UTC(y, m - 1, d)) / DAY_MS);
  if (daysUntil > 20) return null;
  return {
    id: "vat-filing",
    type: "info",
    icon: "Calendar",
    title:
      daysUntil === 0
        ? "VAT period ends today"
        : `VAT period ends in ${daysUntil} day${daysUntil !== 1 ? "s" : ""}`,
    description: "Prepare your VAT report.",
    action: { label: "View VAT report", href: "/reports/vat" },
  };
}
