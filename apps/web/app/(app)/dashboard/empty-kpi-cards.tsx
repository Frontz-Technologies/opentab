"use client";

import { Clock, CreditCard, TrendingUp } from "lucide-react";
import { KpiCard } from "@/components/reports/kpi-card";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { formatMoney } from "@/lib/currency";

/** Zero-value cards of a new organisation, in the user's number format. */
export function EmptyKpiCards({
  currency,
  labels,
}: {
  currency: string;
  labels: { revenue: string; outstanding: string; expenses: string };
}) {
  const numberFormat = useNumberFormat();
  const zero = formatMoney(0, currency, { numberFormat });
  const cards = [
    { label: labels.revenue, icon: TrendingUp, variant: "hero" as const },
    { label: labels.outstanding, icon: Clock },
    { label: labels.expenses, icon: CreditCard },
  ];

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
      {cards.map((card) => (
        <KpiCard
          key={card.label}
          label={card.label}
          value={zero}
          icon={card.icon}
          changePercent={null}
          secondary=""
          variant={card.variant}
        />
      ))}
    </div>
  );
}
