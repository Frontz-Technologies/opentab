"use client";

import { useState, useEffect } from "react";
import { useTranslations } from "next-intl";
import { formatMoney } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import type { VatReportData } from "@/lib/reports";
import { unwrapResult } from "@/components/forms/unwrap-result";
import { getVatReport } from "../actions";
import {
  ReportPeriodPicker,
  useReportPeriod,
  type Preset,
} from "../report-period";

const PRESETS = ["month", "lastMonth", "quarter", "year", "lastYear"] as const;

function VatTable({
  title,
  rows,
  total,
  format,
}: {
  title: string;
  rows: VatReportData["output"];
  total: number;
  format: (n: number) => string;
}) {
  const t = useTranslations("reports");
  return (
    <div className="bg-surface-container-low rounded-2xl p-4 sm:p-6 border border-outline-variant/10 mb-6 overflow-x-auto">
      <h3 className="font-label text-sm text-on-surface-variant mb-4">
        {title}
      </h3>
      <table className="w-full text-xs sm:text-sm">
        <thead>
          <tr className="text-on-surface-variant text-xs uppercase tracking-widest border-b border-outline-variant/10">
            <th className="text-left py-2">{t("rate")}</th>
            <th className="text-right py-2">{t("taxableBase")}</th>
            <th className="text-right py-2">{t("vatAmount")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.rate} className="border-b border-outline-variant/5">
              <td className="py-2 text-on-surface">{row.label}</td>
              <td className="py-2 pl-2 text-right font-mono text-on-surface">
                {format(row.taxableBase)}
              </td>
              <td className="py-2 pl-2 text-right font-mono text-on-surface">
                {format(row.vatAmount)}
              </td>
            </tr>
          ))}
          <tr className="font-bold">
            <td className="py-2 text-on-surface">{t("total")}</td>
            <td />
            <td className="py-2 pl-2 text-right font-mono text-on-surface">
              {format(total)}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

interface VatClientProps {
  defaultStart: string;
  defaultEnd: string;
  defaultPreset: Preset;
  currency: string;
}

export function VatClient({
  defaultStart,
  defaultEnd,
  defaultPreset,
  currency,
}: VatClientProps) {
  const t = useTranslations("reports");
  const numberFormat = useNumberFormat();
  const formatTotal = (n: number) => formatMoney(n, currency, { numberFormat });
  const period = useReportPeriod(defaultStart, defaultEnd, defaultPreset);
  const { startDate, endDate, isPending, startTransition } = period;
  const [data, setData] = useState<VatReportData | null>(null);
  useEffect(() => {
    startTransition(async () => {
      const result = await getVatReport(startDate, endDate);
      setData(unwrapResult(result));
    });
  }, [startDate, endDate, startTransition]);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 mb-8">
        <ReportPeriodPicker period={period} presets={PRESETS} />
      </div>

      {data && (
        <div className={isPending ? "opacity-60 transition-opacity" : ""}>
          <VatTable
            title={t("outputVat")}
            rows={data.output}
            total={data.totalOutput}
            format={formatTotal}
          />
          <VatTable
            title={t("inputVat")}
            rows={data.input}
            total={data.totalInput}
            format={formatTotal}
          />

          {/* Net Payable */}
          <div
            className={`rounded-2xl p-6 border text-center ${
              data.netPayable > 0
                ? "bg-tertiary-container/15 border-tertiary/30"
                : "bg-primary-container/15 border-primary/30"
            }`}
          >
            <p className="text-xs text-on-surface-variant uppercase tracking-widest mb-2">
              {data.netPayable > 0 ? t("netPayable") : t("vatRefund")}
            </p>
            <p className="text-3xl font-bold text-on-surface">
              {formatTotal(Math.abs(data.netPayable))}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
