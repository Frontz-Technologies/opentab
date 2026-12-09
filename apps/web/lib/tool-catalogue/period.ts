export const PERIOD_PRESETS = [
  "this_month",
  "last_month",
  "this_quarter",
  "last_quarter",
  "ytd",
  "this_year",
  "last_year",
  "custom",
] as const;

export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export type ResolvedPeriod = {
  preset: PeriodPreset;
  start: string;
  end: string;
  /** Same dates one year earlier. */
  compare: { start: string; end: string };
};

const MAX_RANGE_YEARS = 5;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const daysIn = (y: number, m: number) =>
  new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * Calendar date (YYYY-MM-DD) of `now` in an IANA time zone. An invalid
 * zone falls back to UTC.
 */
export function todayInZone(now: Date, timeZone: string): string {
  const format = (tz: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  try {
    return format(timeZone);
  } catch (e) {
    if (e instanceof RangeError) return format("UTC");
    throw e;
  }
}

function parseIso(value: string): [number, number, number] {
  const m = ISO_DATE.exec(value);
  if (!m) throw new Error(`invalid_period: "${value}" is not YYYY-MM-DD`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) {
    throw new Error(`invalid_period: "${value}" is not a calendar date`);
  }
  return [y, mo, d];
}

export function yearEarlier(value: string): string {
  const [y, m, d] = parseIso(value);
  return iso(y - 1, m, Math.min(d, daysIn(y - 1, m)));
}

function range(
  preset: PeriodPreset,
  today: string,
  from?: string,
  to?: string,
): { start: string; end: string } {
  const [y, m, d] = parseIso(today);
  const q = Math.floor((m - 1) / 3);
  switch (preset) {
    case "this_month":
      return { start: iso(y, m, 1), end: iso(y, m, daysIn(y, m)) };
    case "last_month": {
      const [ly, lm] = m === 1 ? [y - 1, 12] : [y, m - 1];
      return { start: iso(ly, lm, 1), end: iso(ly, lm, daysIn(ly, lm)) };
    }
    case "this_quarter":
    case "last_quarter": {
      const idx = preset === "this_quarter" ? q : q - 1;
      const qy = idx < 0 ? y - 1 : y;
      const first = ((idx + 4) % 4) * 3 + 1;
      return {
        start: iso(qy, first, 1),
        end: iso(qy, first + 2, daysIn(qy, first + 2)),
      };
    }
    case "ytd":
      return { start: iso(y, 1, 1), end: iso(y, m, d) };
    case "this_year":
      return { start: iso(y, 1, 1), end: iso(y, 12, 31) };
    case "last_year":
      return { start: iso(y - 1, 1, 1), end: iso(y - 1, 12, 31) };
    case "custom": {
      if (!from || !to) {
        throw new Error("invalid_period: custom needs both from and to");
      }
      parseIso(from);
      parseIso(to);
      if (from > to) throw new Error("invalid_period: from is after to");
      const [fy, fm, fd] = parseIso(from);
      if (
        to >
        iso(
          fy + MAX_RANGE_YEARS,
          fm,
          Math.min(fd, daysIn(fy + MAX_RANGE_YEARS, fm)),
        )
      ) {
        throw new Error(
          `invalid_period: range is longer than ${MAX_RANGE_YEARS} years`,
        );
      }
      return { start: from, end: to };
    }
  }
}

/**
 * Turns a preset (or custom dates) into inclusive ISO dates plus the
 * comparison window one year earlier. All arithmetic is on year, month and
 * day numbers, so the server time zone never matters. Throws
 * `Error("invalid_period: ...")` on bad input.
 */
export function resolvePeriod(
  input: { period?: PeriodPreset; from?: string; to?: string },
  today: string,
): ResolvedPeriod {
  const preset = input.period ?? "this_month";
  const { start, end } = range(preset, today, input.from, input.to);
  return {
    preset,
    start,
    end,
    compare: { start: yearEarlier(start), end: yearEarlier(end) },
  };
}

/** Every calendar month ("YYYY-MM") touched by start..end inclusive. */
export function monthsBetween(start: string, end: string): string[] {
  const [sy, sm] = parseIso(start);
  const [ey, em] = parseIso(end);
  const out: string[] = [];
  for (let y = sy, m = sm; y < ey || (y === ey && m <= em); ) {
    out.push(`${y}-${pad(m)}`);
    if (m === 12) {
      y += 1;
      m = 1;
    } else m += 1;
  }
  return out;
}
