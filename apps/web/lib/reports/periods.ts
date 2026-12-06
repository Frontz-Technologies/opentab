import { resolvePeriod, type PeriodPreset } from "@/lib/tool-catalogue";
import type { PeriodKey, DateRange } from "./types";

const DAY_MS = 86_400_000;
const ALL_TIME_START = "2000-01-01";

const PRESET: Record<"month" | "quarter" | "year", PeriodPreset> = {
  month: "this_month",
  quarter: "this_quarter",
  year: "this_year",
};

const PREVIOUS_PRESET: Record<"month" | "quarter" | "year", PeriodPreset> = {
  month: "last_month",
  quarter: "last_quarter",
  year: "last_year",
};

/** UTC-midnight Date for a YYYY-MM-DD string; queries read it with toISOString. */
const utcDay = (iso: string) => new Date(`${iso}T00:00:00Z`);
const shiftDays = (iso: string, days: number) =>
  new Date(utcDay(iso).getTime() + days * DAY_MS).toISOString().slice(0, 10);

/**
 * First and last day of a dashboard period. `today` is the user's calendar
 * date (YYYY-MM-DD), so the server clock and zone never matter.
 */
export function periodToDateRange(period: PeriodKey, today: string): DateRange {
  switch (period) {
    case "month":
    case "quarter":
    case "year": {
      const r = resolvePeriod({ period: PRESET[period] }, today);
      return { start: utcDay(r.start), end: utcDay(r.end) };
    }
    case "30days":
      return { start: utcDay(shiftDays(today, -30)), end: utcDay(today) };
    case "all":
      return { start: utcDay(ALL_TIME_START), end: utcDay(today) };
  }
}

export function previousPeriodRange(
  period: PeriodKey,
  today: string,
): DateRange | null {
  switch (period) {
    case "all":
      return null;
    case "30days": {
      const end = shiftDays(today, -31);
      return { start: utcDay(shiftDays(end, -29)), end: utcDay(end) };
    }
    case "month":
    case "quarter":
    case "year": {
      const r = resolvePeriod({ period: PREVIOUS_PRESET[period] }, today);
      return { start: utcDay(r.start), end: utcDay(r.end) };
    }
  }
}

export function timeBucket(period: PeriodKey): "day" | "week" | "month" {
  switch (period) {
    case "month":
    case "30days":
      return "day";
    case "quarter":
      return "week";
    case "year":
    case "all":
      return "month";
  }
}
