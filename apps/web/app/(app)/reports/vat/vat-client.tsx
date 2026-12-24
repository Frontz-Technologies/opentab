"use client";

import { useState, useTransition, useEffect } from "react";
import { format, parseISO } from "date-fns";
import { useTranslations } from "next-intl";
import { formatMoney } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { type DateRange } from "react-day-picker";
import type { VatReportData } from "@/lib/reports/types";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { unwrapResult } from "@/components/forms/unwrap-result";
import { getVatReport, resolveReportPeriod } from "../actions";

type Preset = "month" | "lastMonth" | "quarter" | "year" | "lastYear";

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
  const [startDate, setStartDate] = useState(defaultStart);
  const [endDate, setEndDate] = useState(defaultEnd);
  const [data, setData] = useState<VatReportData | null>(null);
  const [isPending, startTransition] = useTransition();
  const [activePreset, setActivePreset] = useState<Preset | null>(
    defaultPreset,
  );

  useEffect(() => {
    startTransition(async () => {
      const result = await getVatReport(startDate, endDate);
      setData(unwrapResult(result));
    });
  }, [startDate, endDate]);

  // The server works out the dates from today in the user's time zone.
  const setPreset = (preset: Preset) => {
    startTransition(async () => {
      const { start, end } = unwrapResult(await resolveReportPeriod(preset));
      setActivePreset(preset);
      setStartDate(start);
      setEndDate(end);
    });
  };

  const handleRangeChange = (r: DateRange | undefined) => {
    setActivePreset(null);
    if (r?.from) setStartDate(format(r.from, "yyyy-MM-dd"));
    if (r?.to) setEndDate(format(r.to, "yyyy-MM-dd"));
  };

  const range: DateRange | undefined = startDate
    ? {
        from: parseISO(startDate),
        to: endDate ? parseISO(endDate) : undefined,
      }
    : undefined;

  const presets: { key: Preset; label: string }[] = [
    { key: "month", label: t("periodMonth") },
    { key: "lastMonth", label: t("periodLastMonth") },
    { key: "quarter", label: t("periodQuarter") },
    { key: "year", label: t("periodYear") },
    { key: "lastYear", label: t("periodLastYear") },
  ];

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
          {presets.map(({ key, label }) => {
            const active = activePreset === key;
            return (
              <button
                key={key}
                onClick={() => setPreset(key)}
                className={`px-3 py-1.5 rounded-full text-xs font-label uppercase tracking-wider transition-colors ${
                  active
                    ? "bg-primary-container/20 text-primary"
                    : "text-on-surface-variant hover:bg-surface-container-high"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {data && (
        <div className={isPending ? "opacity-60 transition-opacity" : ""}>
          {/* Output VAT */}
          <div className="bg-surface-container-low rounded-2xl p-4 sm:p-6 border border-outline-variant/10 mb-6 overflow-x-auto">
            <h3 className="font-label text-sm text-on-surface-variant mb-4">
              {t("outputVat")}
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
                {data.output.map((row) => (
                  <tr
                    key={row.rate}
                    className="border-b border-outline-variant/5"
                  >
                    <td className="py-2 text-on-surface">{row.label}</td>
                    <td className="py-2 pl-2 text-right font-mono text-on-surface">
                      {formatTotal(row.taxableBase)}
                    </td>
                    <td className="py-2 pl-2 text-right font-mono text-on-surface">
                      {formatTotal(row.vatAmount)}
                    </td>
                  </tr>
                ))}
                <tr className="font-bold">
                  <td className="py-2 text-on-surface">{t("total")}</td>
                  <td />
                  <td className="py-2 pl-2 text-right font-mono text-on-surface">
                    {formatTotal(data.totalOutput)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Input VAT */}
          <div className="bg-surface-container-low rounded-2xl p-4 sm:p-6 border border-outline-variant/10 mb-6 overflow-x-auto">
            <h3 className="font-label text-sm text-on-surface-variant mb-4">
              {t("inputVat")}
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
                {data.input.map((row) => (
                  <tr
                    key={row.rate}
                    className="border-b border-outline-variant/5"
                  >
                    <td className="py-2 text-on-surface">{row.label}</td>
                    <td className="py-2 pl-2 text-right font-mono text-on-surface">
                      {formatTotal(row.taxableBase)}
                    </td>
                    <td className="py-2 pl-2 text-right font-mono text-on-surface">
                      {formatTotal(row.vatAmount)}
                    </td>
                  </tr>
                ))}
                <tr className="font-bold">
                  <td className="py-2 text-on-surface">{t("total")}</td>
                  <td />
                  <td className="py-2 pl-2 text-right font-mono text-on-surface">
                    {formatTotal(data.totalInput)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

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
