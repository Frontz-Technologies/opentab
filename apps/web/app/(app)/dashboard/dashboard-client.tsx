"use client";

import { useState, useTransition, useEffect, useCallback } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { Clock, CreditCard, PiggyBank, TrendingUp } from "lucide-react";
import type { DashboardData, PeriodKey } from "@/lib/reports/types";
import type { InsightCard } from "@/lib/reports/insights/types";
import { PeriodSelector } from "@/components/reports/period-selector";
import { KpiCard } from "@/components/reports/kpi-card";
import { RevenueExpensesChart } from "@/components/reports/charts/revenue-expenses-chart";
import { ExpenseCategoryDonut } from "@/components/reports/charts/expense-category-donut";
import { RevenueByClientBar } from "@/components/reports/charts/revenue-by-client-bar";
import { InsightCardsRow } from "@/components/reports/insight-cards-row";
import { getDashboardData } from "./actions";
import { useTranslations } from "next-intl";
import { formatMoney, formatPercent } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";

function mergeChartData(
  revenue: Array<{ bucket: string; total: number }>,
  expenses: Array<{ bucket: string; total: number }>,
) {
  const map = new Map<
    string,
    { bucket: string; revenue: number; expenses: number }
  >();
  for (const r of revenue) {
    map.set(r.bucket, {
      bucket: r.bucket,
      revenue: r.total,
      expenses: 0,
    });
  }
  for (const e of expenses) {
    const existing = map.get(e.bucket);
    if (existing) {
      existing.expenses = e.total;
    } else {
      map.set(e.bucket, {
        bucket: e.bucket,
        revenue: 0,
        expenses: e.total,
      });
    }
  }
  return Array.from(map.values()).sort((a, b) =>
    a.bucket.localeCompare(b.bucket),
  );
}

export function DashboardClient({
  initialData,
  initialInsights,
  currency,
}: {
  initialData: DashboardData;
  initialInsights: InsightCard[];
  currency: string;
}) {
  const numberFormat = useNumberFormat();
  const money = (n: number) =>
    formatMoney(n, currency, { compact: "auto", numberFormat });
  const searchParams = useSearchParams();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const t = useTranslations("dashboard");

  const periodParam = (searchParams.get("period") as PeriodKey) || "month";
  const [data, setData] = useState(initialData);
  const [insights, setInsights] = useState(initialInsights);
  const [period, setPeriod] = useState<PeriodKey>(periodParam);

  const loadData = useCallback(
    (p: PeriodKey) => {
      startTransition(async () => {
        const result = await getDashboardData(p);
        const { insights: newInsights, ...dashData } = result;
        setData(dashData);
        setInsights(newInsights);
      });
    },
    [startTransition],
  );

  useEffect(() => {
    if (period !== initialData.period) {
      loadData(period);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handlePeriodChange = (p: PeriodKey) => {
    setPeriod(p);
    router.replace(`/dashboard?period=${p}`, { scroll: false });
    loadData(p);
  };

  const chartData = mergeChartData(
    data.cashFlow.revenue,
    data.cashFlow.expenses,
  );

  const { outstanding, netProfit } = data;
  const outstandingSecondary = outstanding.unavailable
    ? t("outstandingUnavailable")
    : `${
        outstanding.overdueCount > 0
          ? t("overdueCount", {
              count: outstanding.overdueCount,
              total: money(outstanding.overdueTotal),
            })
          : t("pendingCount", { count: outstanding.count })
      } · ${t("outstandingVatHint")}`;
  const marginSecondary =
    netProfit.marginPercent === null
      ? ""
      : t("marginLabel", {
          value: formatPercent(netProfit.marginPercent, numberFormat),
        });

  // The three smaller cards share the size the longest of them needs.
  const sharedChars = Math.max(
    outstanding.unavailable ? 0 : money(outstanding.value).length,
    money(data.expenses.value).length,
    money(data.netProfit.value).length,
  );

  return (
    <div className={isPending ? "opacity-60 transition-opacity" : ""}>
      <div className="mb-6">
        <PeriodSelector selected={period} onChange={handlePeriodChange} />
        <p className="mt-3 text-xs text-on-surface-variant">
          {data.expensesExcludeVat
            ? t("basisNote")
            : t("basisNoteVatNotReclaimed")}
        </p>
      </div>

      {/* Insights go above the KPIs — actionable call-outs (overdue,
          aging, tax-reserve, high concentration) take priority over
          steady-state gauges. Full-width, responsive auto-fit grid. */}
      {insights.length > 0 && (
        <div className="mb-8">
          <InsightCardsRow insights={insights} />
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <KpiCard
          label={t("revenue")}
          value={money(data.revenue.value)}
          icon={TrendingUp}
          changePercent={data.revenue.changePercent}
          secondary={data.revenue.secondary}
          comparisonLabel={data.comparisonLabel}
          variant="hero"
        />
        <KpiCard
          label={t("outstanding")}
          value={outstanding.unavailable ? "–" : money(outstanding.value)}
          sizeChars={sharedChars}
          icon={Clock}
          changePercent={outstanding.changePercent}
          secondary={outstandingSecondary}
        />
        <KpiCard
          label={t("expenses")}
          value={money(data.expenses.value)}
          sizeChars={sharedChars}
          icon={CreditCard}
          changePercent={data.expenses.changePercent}
          secondary={data.expenses.secondary}
          comparisonLabel={data.comparisonLabel}
        />
        <KpiCard
          label={t("netProfit")}
          value={money(data.netProfit.value)}
          sizeChars={sharedChars}
          icon={PiggyBank}
          changePercent={data.netProfit.changePercent}
          secondary={marginSecondary}
          comparisonLabel={data.comparisonLabel}
        />
      </div>

      <div className="bg-surface-container-low rounded-2xl p-6 mb-8">
        <h3 className="font-label text-sm text-on-surface-variant mb-4">
          {t("revenue")} vs {t("expenses")}
        </h3>
        {chartData.length > 0 ? (
          <RevenueExpensesChart data={chartData} currency={currency} />
        ) : (
          <div className="flex items-center justify-center h-[300px]">
            <p className="text-on-surface-variant text-sm">{t("noData")}</p>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 mb-8">
        <div className="bg-surface-container-low rounded-2xl p-6 border border-outline-variant/10">
          <h3 className="font-label text-sm text-on-surface-variant mb-4">
            {t("expenses")}
          </h3>
          {data.expensesByCategory.length > 0 ? (
            <ExpenseCategoryDonut
              data={data.expensesByCategory}
              totalExpenses={data.expenses.value}
              currency={currency}
            />
          ) : (
            <div className="flex items-center justify-center h-[200px]">
              <p className="text-on-surface-variant text-sm">{t("noData")}</p>
            </div>
          )}
        </div>
        <div className="bg-surface-container-low rounded-2xl p-6 border border-outline-variant/10">
          <h3 className="font-label text-sm text-on-surface-variant mb-4">
            {t("revenue")}
          </h3>
          {data.revenueByClient.length > 0 ? (
            <RevenueByClientBar
              data={data.revenueByClient}
              currency={currency}
            />
          ) : (
            <div className="flex items-center justify-center h-[200px]">
              <p className="text-on-surface-variant text-sm">{t("noData")}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
