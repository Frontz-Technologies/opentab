"use client";

import { useFormatter, useTranslations } from "next-intl";
import { Receipt, TrendingUp } from "lucide-react";
import type { PinnedWidget } from "@/lib/dashboard-widgets";
import { formatMoney } from "@/lib/currency";
import { KpiCard } from "@/components/reports/kpi-card";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { AskAboutThis } from "./ask-about-this";

/** The widgets above the summary cards; they ignore the period selector. */
export function PinnedWidgets({ widgets }: { widgets: PinnedWidget[] }) {
  return (
    <div
      className="mb-8 grid grid-cols-1 gap-4 sm:grid-cols-2"
      data-testid="pinned-widgets"
    >
      {widgets.map((w) => (
        <PinnedWidgetCard key={w.id} widget={w} />
      ))}
    </div>
  );
}

function PinnedWidgetCard({ widget }: { widget: PinnedWidget }) {
  const t = useTranslations("dashboard.widgets");
  const format = useFormatter();
  const numberFormat = useNumberFormat();
  const day = (iso: string) =>
    format.dateTime(new Date(`${iso}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  if (widget.state === "error") {
    return (
      <div
        data-testid={`widget-${widget.id}`}
        className="min-w-0 rounded-2xl bg-surface-container-low p-6"
      >
        <p className="font-label text-xs uppercase tracking-widest text-on-surface-variant">
          {t(`${widget.id}.title`)}
        </p>
        <p className="mt-4 text-sm text-on-surface-variant">{t("error")}</p>
      </div>
    );
  }

  const money = (n: number) =>
    formatMoney(n, widget.currency, { compact: "auto", numberFormat });
  const footer = (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
      <p className="min-w-0 text-xs text-on-surface-variant">
        {widget.lastSynced
          ? t("lastSynced", {
              time: format.dateTime(new Date(widget.lastSynced), {
                dateStyle: "medium",
                timeStyle: "short",
                timeZone: widget.timeZone,
              }),
            })
          : t("basedOnEntered")}
      </p>
      <AskAboutThis question={t(`${widget.id}.question`)} />
    </div>
  );

  if (widget.id === "revenue") {
    const { comparison } = widget;
    return (
      <div data-testid="widget-revenue" className="min-w-0">
        <KpiCard
          label={`${t("revenue.title")} · ${t("revenue.period")}`}
          value={money(widget.total)}
          icon={TrendingUp}
          changePercent={comparison.deltaPercent}
          secondary={
            comparison.deltaPercent === null
              ? t("revenue.noComparison")
              : t("revenue.comparison", { total: money(comparison.total) })
          }
          comparisonLabel={t("revenue.comparedWith", {
            start: day(comparison.start),
            end: day(comparison.end),
          })}
          footer={footer}
        />
      </div>
    );
  }

  return (
    <div data-testid="widget-unpaid" className="min-w-0">
      <KpiCard
        label={`${t("unpaid.title")} · ${t("unpaid.period")}`}
        value={money(widget.outstanding)}
        icon={Receipt}
        changePercent={null}
        secondary={t("unpaid.overdue", {
          count: widget.overdueCount,
          total: money(widget.overdue),
        })}
        footer={footer}
      />
    </div>
  );
}
