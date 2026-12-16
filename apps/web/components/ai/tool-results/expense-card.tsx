"use client";

import type { z } from "zod";
import { useTranslations } from "next-intl";
import { formatMoney } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { ToolBarRows } from "./bar-rows";
import { CardShell } from "./card-shell";
import { labelOrFallback } from "./labels";
import type { expenseView } from "./views";

export function ExpenseCard({ data }: { data: z.output<typeof expenseView> }) {
  const t = useTranslations("ai.tool.card");
  const numberFormat = useNumberFormat();
  const { currency } = data.meta;
  const money = (v: number) => formatMoney(v, currency, { numberFormat });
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
        <p className="text-lg font-semibold tabular-nums text-on-surface sm:text-2xl">
          {money(data.total)}
        </p>
        <p className="text-xs text-on-surface/60">
          {t("expenses.count", { count: data.expenseCount })}
        </p>
      </div>
      <ToolBarRows currency={currency} data={rows} />
    </CardShell>
  );
}
