import type { InsightCard, InsightContext } from "./types";
import { getCountryProvider } from "@/lib/country";

/**
 * The VAT so far in the current period and the previous period's amount.
 * Shown while either period has an amount. No deadline: none is known.
 */
export function vatFilingInsight(ctx: InsightContext): InsightCard | null {
  const { vat } = ctx;
  if (!ctx.vatRegistered || !vat) return null;
  if (!getCountryProvider(ctx.countryCode).capabilities.vatReport) return null;
  if (vat.current.net === 0 && vat.previous.net === 0) return null;
  return {
    id: "vat-filing",
    type: "info",
    icon: "Calendar",
    titleKey: vat.current.net < 0 ? "vatCreditTitle" : "vatPayableTitle",
    descriptionKey:
      vat.previous.net < 0 ? "vatPreviousCredit" : "vatPreviousPayable",
    values: {
      kind: vat.kind === "quarterly" ? "quarter" : "month",
      month: vat.current.month,
      quarter: vat.current.quarter,
      year: vat.current.year,
      previousMonth: vat.previous.monthHead,
      previousQuarter: vat.previous.quarter,
      previousYear: vat.previous.year,
      days: vat.daysLeft,
    },
    money: {
      amount: { amount: Math.abs(vat.current.net), currency: vat.currency },
      previousAmount: {
        amount: Math.abs(vat.previous.net),
        currency: vat.currency,
      },
    },
    action: { labelKey: "vatAction", href: "/reports/vat" },
  };
}
