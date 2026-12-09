import { localizeSeparators, type NumberFormat } from "@/lib/validation/money";

/** The date formats a user can pick in the general settings. */
export type UserDateFormat = "DD/MM/YYYY" | "MM/DD/YYYY" | "YYYY-MM-DD";

/** What a screen needs to show times and sizes the way the user saved them. */
export interface UserFormatPrefs {
  dateFormat: UserDateFormat;
  numberFormat: NumberFormat;
  /** An IANA time zone name such as `Europe/Athens`. */
  timeZone: string;
}

const DEFAULT_DATE_FORMAT: UserDateFormat = "DD/MM/YYYY";

/** A stored date format, or the settings default when it is not one we know. */
export function toUserDateFormat(stored: string | null | undefined) {
  return stored === "MM/DD/YYYY" || stored === "YYYY-MM-DD"
    ? stored
    : DEFAULT_DATE_FORMAT;
}

function partsIn(date: Date, timeZone: string): Record<string, string> {
  const make = (tz: string) =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = make(timeZone);
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    parts = make("UTC");
  }
  return Object.fromEntries(parts.map((p) => [p.type, p.value]));
}

function datePart(p: Record<string, string>, format: UserDateFormat) {
  if (format === "YYYY-MM-DD") return `${p.year}-${p.month}-${p.day}`;
  if (format === "MM/DD/YYYY") return `${p.month}/${p.day}/${p.year}`;
  return `${p.day}/${p.month}/${p.year}`;
}

/** The calendar date in the user's time zone, in the user's date format. */
export function formatUserDate(
  date: Date,
  { dateFormat, timeZone }: Pick<UserFormatPrefs, "dateFormat" | "timeZone">,
): string {
  return datePart(partsIn(date, timeZone), dateFormat);
}

/** Date and time (24 hour) in the user's time zone and date format. */
export function formatUserDateTime(
  date: Date,
  { dateFormat, timeZone }: Pick<UserFormatPrefs, "dateFormat" | "timeZone">,
): string {
  const p = partsIn(date, timeZone);
  return `${datePart(p, dateFormat)} ${p.hour}:${p.minute}`;
}

const UNITS = ["B", "KB", "MB", "GB"] as const;

/** A file size such as `1.2 MB`, with the user's decimal separator. */
export function formatFileSize(
  bytes: number,
  numberFormat: NumberFormat,
): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text = unit === 0 ? String(Math.round(value)) : value.toFixed(1);
  return `${localizeSeparators(text, numberFormat)} ${UNITS[unit]}`;
}
