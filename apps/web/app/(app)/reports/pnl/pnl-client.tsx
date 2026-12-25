"use client";

import { useState, useTransition, useEffect } from "react";
import { format, parseISO } from "date-fns";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { formatMoney } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { LineChart, Plus } from "lucide-react";
import { type DateRange } from "react-day-picker";
import type { PnlReportData } from "@/lib/reports/types";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { unwrapResult } from "@/components/forms/unwrap-result";
import { getPnlReport, exportPnlCsv, resolveReportPeriod } from "../actions";
import { useCategoryLabel } from "@/components/reports/use-category-label";
import { ExpenseCategoryDonut } from "@/components/reports/charts/expense-category-donut";

type Preset = "month" | "quarter" | "year" | "lastYear";

function ChangeIndicator({ value }: { value: number | null }) {
  if (value === null) return null;
  const positive = value >= 0;
  return (
    <span
      className={`text-xs font-medium ${positive ? "text-primary" : "text-tertiary"}`}
    >
      {positive ? "+" : ""}
      {value.toFixed(1)}%
    </span>
  );
}

function SkeletonGrid() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 mb-8">
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className="bg-surface-container-low rounded-2xl p-4 h-24 animate-pulse"
        />
      ))}
    </div>
  );
}

export function PnlClient({
  defaultStart,
  defaultEnd,
  currency,
}: {
  defaultStart: string;
  defaultEnd: string;
  currency: string;
}) {
  const t = useTranslations("reports");
  const categoryLabel = useCategoryLabel();
  const numberFormat = useNumberFormat();
  const formatTotal = (n: number) => formatMoney(n, currency, { numberFormat });
  const [startDate, setStartDate] = useState(defaultStart);
  const [endDate, setEndDate] = useState(defaultEnd);
  const [data, setData] = useState<PnlReportData | null>(null);
  const [isPending, startTransition] = useTransition();
  const [activePreset, setActivePreset] = useState<Preset | null>("month");

  useEffect(() => {
    startTransition(async () => {
      const result = await getPnlReport(startDate, endDate);
      setData(unwrapResult(result));
    });
  }, [startDate, endDate]);

  const handleExport = () => {
    startTransition(async () => {
      const { csv } = unwrapResult(await exportPnlCsv(startDate, endDate));
      const blob = new Blob([csv], { type: "text/csv" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `pnl-${startDate}-${endDate}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    });
  };

  // The server works out the dates from today in the user's time zone.
  const setPreset = (preset: Preset) => {
    startTransition(async () => {
      const { start, end } = unwrapResult(await resolveReportPeriod(preset));
      setActivePreset(preset);
      setStartDate(start);
      setEndDate(end);
    });
  };

  const handleRangeChange = (range: DateRange | undefined) => {
    setActivePreset(null);
    if (range?.from) setStartDate(format(range.from, "yyyy-MM-dd"));
    if (range?.to) setEndDate(format(range.to, "yyyy-MM-dd"));
  };

  const range: DateRange | undefined = startDate
    ? {
        from: parseISO(startDate),
        to: endDate ? parseISO(endDate) : undefined,
      }
    : undefined;

  const isEmpty =
    data !== null &&
    data.revenue.byClient.length === 0 &&
    data.expenses.byCategory.length === 0;

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 mb-8">
        <div className="w-full sm:w-72">
          <DateRangePicker
            value={range}
            onChange={handleRangeChange}
            ariaLabel={t("dateRange")}
          />
        </div>
        <div className="flex flex-wrap gap-1 ml-auto">
          {(["month", "quarter", "year", "lastYear"] as const).map((p) => {
            const active = activePreset === p;
            return (
              <button
                key={p}
                onClick={() => setPreset(p)}
                className={`px-3 py-1.5 rounded-full text-xs font-label uppercase tracking-wider transition-colors ${
                  active
                    ? "bg-primary-container/20 text-primary"
                    : "text-on-surface-variant hover:bg-surface-container-high"
                }`}
              >
                {t(`period${p.charAt(0).toUpperCase() + p.slice(1)}`)}
              </button>
            );
          })}
        </div>
      </div>

      {data && !isEmpty && (
        <p className="-mt-4 mb-6 text-xs text-on-surface-variant">
          {data.expensesExcludeVat
            ? t("basisNote")
            : t("basisNoteVatNotReclaimed")}
        </p>
      )}

      {data === null && isPending && <SkeletonGrid />}

      {isEmpty && (
        <div className="bg-surface-container-low rounded-2xl p-12 flex flex-col items-center text-center">
          <LineChart className="h-12 w-12 text-on-surface-variant mb-4" />
          <h3 className="font-headline text-xl font-semibold text-on-surface mb-2">
            {t("pnlEmptyTitle")}
          </h3>
          <p className="text-sm text-on-surface-variant max-w-md mb-6">
            {t("pnlEmptySubtext")}
          </p>
          <div className="flex flex-wrap gap-3 justify-center">
            <Link
              href="/invoices/new"
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 font-label text-sm font-medium text-on-primary transition-colors hover:bg-primary/90"
            >
              <Plus className="h-[18px] w-[18px]" />
              {t("createInvoiceCta")}
            </Link>
            <Link
              href="/expenses/new"
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-surface-container-high px-5 font-label text-sm font-medium text-on-surface transition-colors hover:bg-surface-container-highest"
            >
              <Plus className="h-[18px] w-[18px]" />
              {t("recordExpenseCta")}
            </Link>
          </div>
        </div>
      )}

      {data && !isEmpty && (
        <div className={isPending ? "opacity-60 transition-opacity" : ""}>
          {/* Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 mb-2">
            <div className="bg-surface-container-low rounded-2xl p-4">
              <p className="text-xs text-on-surface-variant uppercase tracking-widest mb-1">
                {t("revenue")}
              </p>
              <p className="text-xl font-bold text-on-surface">
                {formatTotal(data.revenue.total)}
              </p>
              <ChangeIndicator value={data.comparison.revenueChange} />
            </div>
            <div className="bg-surface-container-low rounded-2xl p-4">
              <p className="text-xs text-on-surface-variant uppercase tracking-widest mb-1">
                {t("expenses")}
              </p>
              <p className="text-xl font-bold text-on-surface">
                {formatTotal(data.expenses.total)}
              </p>
              <ChangeIndicator value={data.comparison.expenseChange} />
            </div>
            <div className="bg-surface-container-low rounded-2xl p-4">
              <p className="text-xs text-on-surface-variant uppercase tracking-widest mb-1">
                {t("netProfit")}
              </p>
              <p className="text-xl font-bold text-on-surface">
                {formatTotal(data.netProfit)}
              </p>
              <ChangeIndicator value={data.comparison.profitChange} />
            </div>
            <div className="bg-surface-container-low rounded-2xl p-4">
              <p className="text-xs text-on-surface-variant uppercase tracking-widest mb-1">
                {t("profitMargin")}
              </p>
              <p className="text-xl font-bold text-on-surface">
                {data.profitMargin.toFixed(1)}%
              </p>
            </div>
          </div>
          <p className="mb-8 text-xs text-on-surface-variant">
            {t(
              data.comparison.periodRunning
                ? "pnlComparedWithSoFar"
                : "pnlComparedWith",
            )}
          </p>

          {/* Revenue by Client */}
          <div className="bg-surface-container-low rounded-2xl p-6 mb-8 overflow-x-auto">
            <h3 className="font-label text-sm text-on-surface-variant mb-4">
              {t("revenue")} {t("byClient")}
            </h3>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-on-surface-variant text-xs uppercase tracking-widest border-b border-outline-variant/10">
                  <th className="text-left py-2">{t("client")}</th>
                  <th className="text-right py-2">{t("invoiceCount")}</th>
                  <th className="text-right py-2">{t("total")}</th>
                </tr>
              </thead>
              <tbody>
                {data.revenue.byClient.map((c) => (
                  <tr
                    key={c.contactId}
                    className="border-b border-outline-variant/5"
                  >
                    <td className="py-2 text-on-surface">
                      {c.displayName || t("unnamedClient")}
                    </td>
                    <td className="py-2 text-right font-mono text-on-surface-variant">
                      {c.invoiceCount}
                    </td>
                    <td className="py-2 text-right font-mono text-on-surface">
                      {formatTotal(c.total)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Expenses by Category */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 mb-8">
            <div className="bg-surface-container-low rounded-2xl p-6">
              <h3 className="font-label text-sm text-on-surface-variant mb-4">
                {t("expenses")} {t("byCategory")}
              </h3>
              {data.expenses.byCategory.length > 0 ? (
                <ExpenseCategoryDonut
                  data={data.expenses.byCategory}
                  totalExpenses={data.expenses.total}
                  currency={currency}
                />
              ) : (
                <p className="text-on-surface-variant text-sm">{t("noData")}</p>
              )}
            </div>
            <div className="bg-surface-container-low rounded-2xl p-6 overflow-x-auto">
              <h3 className="font-label text-sm text-on-surface-variant mb-4">
                {t("expenses")} {t("byCategory")}
              </h3>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-on-surface-variant text-xs uppercase tracking-widest border-b border-outline-variant/10">
                    <th className="text-left py-2">{t("category")}</th>
                    <th className="text-right py-2">{t("amount")}</th>
                    <th className="text-right py-2">{t("percentage")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.expenses.byCategory.map((c) => (
                    <tr
                      key={c.categoryId}
                      className="border-b border-outline-variant/5"
                    >
                      <td className="py-2 text-on-surface">
                        {categoryLabel(c)}
                      </td>
                      <td className="py-2 text-right font-mono text-on-surface">
                        {formatTotal(c.total)}
                      </td>
                      <td className="py-2 text-right font-mono text-on-surface-variant">
                        {c.percentage.toFixed(1)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Export */}
          <div className="flex gap-3">
            <button
              onClick={handleExport}
              className="px-4 py-2 rounded-lg bg-surface-container-high text-on-surface text-sm font-medium hover:bg-surface-container-highest transition-colors"
            >
              {t("exportCsv")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
