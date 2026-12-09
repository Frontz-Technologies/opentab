import { z } from "zod";

/** Regex for the YYYY-MM period format. */
export const PERIOD_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** True when value is a string matching PERIOD_PATTERN with year 2000..2100. */
export function isValidPeriod(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = PERIOD_PATTERN.exec(value);
  if (!match) return false;
  const year = parseInt(match[1], 10);
  return year >= 2000 && year <= 2100;
}

/** Zod schema for a valid period string. */
export const periodSchema = z
  .string()
  .refine(isValidPeriod, { message: "Invalid period" });

/** First day, last day and next month's first day of a period. */
export function monthRange(period: string): {
  from: string;
  to: string;
  nextMonthStart: string;
} {
  if (!isValidPeriod(period)) throw new Error("Invalid period");
  const [yearStr, monthStr] = period.split("-");
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10);

  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;

  return {
    from: `${period}-01`,
    to: `${period}-${String(lastDay).padStart(2, "0")}`,
    nextMonthStart: `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}-01`,
  };
}

/** The previous calendar month of `now` in UTC, as YYYY-MM. */
export function defaultPeriod(now: Date): string {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const prevMonth = month === 0 ? 12 : month;
  const prevYear = month === 0 ? year - 1 : year;
  return `${String(prevYear).padStart(4, "0")}-${String(prevMonth).padStart(2, "0")}`;
}

/** True when the period is after the current UTC month of `now`. */
export function isFuturePeriod(period: string, now: Date): boolean {
  if (!isValidPeriod(period)) throw new Error("Invalid period");
  const [yearStr, monthStr] = period.split("-");
  const pYear = parseInt(yearStr, 10);
  const pMonth = parseInt(monthStr, 10);
  const cYear = now.getUTCFullYear();
  const cMonth = now.getUTCMonth() + 1;
  return pYear > cYear || (pYear === cYear && pMonth > cMonth);
}
