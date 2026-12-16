import { differenceInCalendarDays, parseISO } from "date-fns";

/** Whole days between two ISO dates (YYYY-MM-DD), never negative. */
export function daysApart(a: string, b: string): number {
  return Math.abs(differenceInCalendarDays(parseISO(a), parseISO(b)));
}

/** True when two ISO dates (YYYY-MM-DD) are at most `days` apart. */
export function withinDays(a: string, b: string, days: number): boolean {
  return daysApart(a, b) <= days;
}
