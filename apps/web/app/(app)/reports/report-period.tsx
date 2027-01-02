"use client";

import { useState, useTransition } from "react";
import { format, parseISO } from "date-fns";
import { useTranslations } from "next-intl";
import { type DateRange } from "react-day-picker";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { unwrapResult } from "@/components/forms/unwrap-result";
import { resolveReportPeriod } from "./actions";

export type Preset = "month" | "lastMonth" | "quarter" | "year" | "lastYear";

/** The dates a report shows; its loads share `startTransition`. */
export function useReportPeriod(
  defaultStart: string,
  defaultEnd: string,
  defaultPreset: Preset,
) {
  const [startDate, setStartDate] = useState(defaultStart);
  const [endDate, setEndDate] = useState(defaultEnd);
  const [isPending, startTransition] = useTransition();
  const [activePreset, setActivePreset] = useState<Preset | null>(
    defaultPreset,
  );

  // The server works out the dates from today in the user's time zone.
  const setPreset = (preset: Preset) => {
    startTransition(async () => {
      const { start, end } = unwrapResult(await resolveReportPeriod(preset));
      setActivePreset(preset);
      setStartDate(start);
      setEndDate(end);
    });
  };

  const setRange = (range: DateRange | undefined) => {
    setActivePreset(null);
    if (range?.from) setStartDate(format(range.from, "yyyy-MM-dd"));
    if (range?.to) setEndDate(format(range.to, "yyyy-MM-dd"));
  };

  return {
    startDate,
    endDate,
    isPending,
    startTransition,
    activePreset,
    setPreset,
    setRange,
  };
}

export function ReportPeriodPicker({
  period,
  presets,
}: {
  period: ReturnType<typeof useReportPeriod>;
  presets: readonly Preset[];
}) {
  const t = useTranslations("reports");
  const { startDate, endDate, activePreset, setPreset, setRange } = period;
  const range: DateRange | undefined = startDate
    ? {
        from: parseISO(startDate),
        to: endDate ? parseISO(endDate) : undefined,
      }
    : undefined;
  return (
    <>
      <div className="w-full sm:w-72">
        <DateRangePicker
          value={range}
          onChange={setRange}
          ariaLabel={t("dateRange")}
        />
      </div>
      <div className="flex flex-wrap gap-1 ml-auto">
        {presets.map((p) => (
          <button
            key={p}
            onClick={() => setPreset(p)}
            className={`px-3 py-1.5 rounded-full text-xs font-label uppercase tracking-wider transition-colors ${
              activePreset === p
                ? "bg-primary-container/20 text-primary"
                : "text-on-surface-variant hover:bg-surface-container-high"
            }`}
          >
            {t(`period${p.charAt(0).toUpperCase() + p.slice(1)}`)}
          </button>
        ))}
      </div>
    </>
  );
}
