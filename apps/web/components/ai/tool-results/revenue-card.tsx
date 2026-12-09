"use client";

import type { z } from "zod";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { formatMoney, formatPercent } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { ToolBarChart } from "./bar-chart";
import { CardShell } from "./card-shell";
import { monthLabel } from "./labels";
import type { revenueView } from "./views";

const MAX_COLUMNS = 24;

export function RevenueCard({ data }: { data: z.output<typeof revenueView> }) {
  const t = useTranslations("ai.tool.card");
  const locale = useLocale();
  const format = useFormatter();
  const numberFormat = useNumberFormat();
  const { currency } = data.meta;
  const money = (v: number) => formatMoney(v, currency, { numberFormat });
  const { comparison } = data;
  const day = (iso: string) =>
    format.dateTime(new Date(`${iso}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  return (
    <CardShell title={t("revenue.title")} period={data.period} meta={data.meta}>
      <div>
        <p className="text-lg font-semibold tabular-nums text-on-surface sm:text-2xl">
          {money(data.total)}
        </p>
        <p className="text-xs text-on-surface/60">
          {t("revenue.invoices", { count: data.invoiceCount })}
        </p>
      </div>
      <p className="text-xs text-on-surface/70">
        {t("revenue.comparison", {
          start: day(comparison.start),
          end: day(comparison.end),
          total: money(comparison.total),
        })}{" "}
        {comparison.deltaPercent === null
          ? t("revenue.noComparison")
          : t("revenue.delta", {
              percent: formatPercent(comparison.deltaPercent, numberFormat),
            })}
      </p>
      <ToolBarChart
        title={t("revenue.title")}
        currency={currency}
        data={data.series.slice(-MAX_COLUMNS).map((s) => ({
          label: monthLabel(s.month, locale),
          value: s.total,
        }))}
      />
    </CardShell>
  );
}
