import { differenceInCalendarDays, parseISO } from "date-fns";

/** True when two ISO dates (YYYY-MM-DD) are at most `days` apart. */
export function withinDays(a: string, b: string, days: number): boolean {
  return Math.abs(differenceInCalendarDays(parseISO(a), parseISO(b))) <= days;
}
