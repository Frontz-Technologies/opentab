"use client";

import type { z } from "zod";
import { useTranslations } from "next-intl";
import { formatMoney } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { ToolBarChart } from "./bar-chart";
import { CardShell } from "./card-shell";
import { labelOrFallback } from "./labels";
import type { expenseView } from "./views";

export function ExpenseCard({ data }: { data: z.output<typeof expenseView> }) {
  const t = useTranslations("ai.tool.card");
  const numberFormat = useNumberFormat();
  const { currency } = data.meta;
  const money = (v: number) => formatMoney(v, currency, { numberFormat });
  const { comparison } = data;
  const rows = data.categories.map((c) => ({
    label: labelOrFallback(c.name, t("unnamedCategory")),
    value: c.total,
  }));
  if (data.uncategorised.total !== 0) {
    rows.push({
      label: t("expenses.uncategorised"),
      value: data.uncategorised.total,
    });
  }
  if (data.otherTotal !== 0) {
    rows.push({ label: t("expenses.other"), value: data.otherTotal });
  }

  return (
    <CardShell
      title={t("expenses.title")}
      period={data.period}
      meta={data.meta}
    >
      <div>
        <p className="text-2xl font-semibold text-on-surface">
          {money(data.total)}
        </p>
        <p className="text-xs text-on-surface/60">
          {t("expenses.count", { count: data.expenseCount })}
        </p>
      </div>
      <p className="text-xs text-on-surface/70">
        {t("expenses.comparison", {
          start: comparison.start,
          end: comparison.end,
          total: money(comparison.total),
        })}{" "}
        {comparison.deltaPercent === null
          ? t("revenue.noComparison")
          : t("revenue.delta", { percent: comparison.deltaPercent })}
      </p>
      <ToolBarChart
        horizontal
        title={t("expenses.title")}
        currency={currency}
        data={rows}
      />
    </CardShell>
  );
}
