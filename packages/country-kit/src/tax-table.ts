import { z } from "zod";

export interface TaxTableSource {
  url: string;
  title: string;
}

export interface TaxTableEntry<T> {
  fromYear: number;
  /** Last year the entry applies to; null while it is the open-ended newest. */
  toYear: number | null;
  values: T;
  /** One source, or several when the figures come from more than one document. */
  source: TaxTableSource | TaxTableSource[];
  /** ISO date a person last checked the source link; not owner confirmation of the values. */
  reviewedOn: string;
}

/** Versioned tax data. Stored as JSON and checked by `validateTaxTable`. */
export interface TaxTable<T> {
  id: string;
  entries: Array<TaxTableEntry<T>>;
}

export class TaxTableMissingError extends Error {
  name = "TaxTableMissingError";
  constructor(
    readonly table: string,
    readonly year: number,
  ) {
    super(`No ${table} tax table for ${year}`);
  }
}

/** The entry's sources as a list, whether it stores one or several. */
export function sourcesOf<T>(entry: TaxTableEntry<T>): TaxTableSource[] {
  return Array.isArray(entry.source) ? entry.source : [entry.source];
}

export function taxTableFor<T>(
  table: TaxTable<T>,
  year: number,
): TaxTableEntry<T> {
  const entry = table.entries.find(
    (e) => year >= e.fromYear && (e.toYear === null || year <= e.toYear),
  );
  if (!entry) throw new TaxTableMissingError(table.id, year);
  return entry;
}

const isoDate = z.string().refine((s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && d.toISOString().startsWith(s);
}, "must be a real ISO date");

const httpsUrl = z
  .string()
  .refine((s) => URL.canParse(s) && new URL(s).protocol === "https:", {
    message: "must be an https URL",
  });

const sourceSchema = z.object({ url: httpsUrl, title: z.string().min(1) });

const entrySchema = z.object({
  fromYear: z.number().int(),
  toYear: z.number().int().nullable(),
  values: z.unknown(),
  source: z.union([sourceSchema, z.array(sourceSchema).min(1)]),
  reviewedOn: isoDate,
});

const tableSchema = z.object({
  id: z.string().min(1),
  entries: z.array(entrySchema).min(1),
});

/** Entries of years up to the current one keep their values and source. */
function assertHistoryKept(
  table: TaxTable<unknown>,
  previous: TaxTable<unknown>,
  today: string,
): void {
  const currentYear = Number(today.slice(0, 4));
  const cover = (t: TaxTable<unknown>, year: number) =>
    t.entries.find(
      (e) => year >= e.fromYear && (e.toYear === null || year <= e.toYear),
    );
  for (const old of previous.entries) {
    if (old.fromYear > currentYear) continue;
    const last = Math.min(old.toYear ?? currentYear, currentYear);
    for (let year = old.fromYear; year <= last; year++) {
      const kept = cover(table, year);
      const was = cover(previous, year);
      const same =
        kept &&
        was &&
        JSON.stringify([kept.values, kept.source]) ===
          JSON.stringify([was.values, was.source]);
      if (!same) {
        throw new Error(`${table.id}: year ${year} must not change`);
      }
    }
  }
}

/**
 * Throws when the table is not fit to ship: a field is missing or malformed,
 * a review date lies after `today` (ISO date, rule skipped when omitted), or
 * the year ranges overlap or leave more than one entry open-ended. With
 * `previous` (the table as released, needs `today`), entries that start in or
 * before the current year may change only `toYear` and `reviewedOn`.
 */
export function validateTaxTable(
  table: TaxTable<unknown>,
  today?: string,
  previous?: TaxTable<unknown>,
): void {
  if (previous) {
    if (!today) throw new Error(`${table.id}: history check needs today`);
    assertHistoryKept(table, previous, today);
  }
  const parsed = tableSchema.parse(table);
  const sorted = [...parsed.entries].sort((a, b) => a.fromYear - b.fromYear);
  sorted.forEach((e, i) => {
    if (today && e.reviewedOn > today) {
      throw new Error(
        `${table.id}: reviewedOn ${e.reviewedOn} is in the future`,
      );
    }
    if (e.toYear !== null && e.toYear < e.fromYear) {
      throw new Error(`${table.id}: toYear before fromYear in ${e.fromYear}`);
    }
    const next = sorted[i + 1];
    if (!next) return;
    if (e.toYear === null || e.toYear >= next.fromYear) {
      throw new Error(
        `${table.id}: entries ${e.fromYear} and ${next.fromYear} overlap`,
      );
    }
  });
}
