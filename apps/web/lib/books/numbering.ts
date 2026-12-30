import { and, eq, sql } from "drizzle-orm";
import { documents, documentSeries } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { formatInvoiceNumber } from "@/lib/sequences";
import type { normalizeDocumentNumber as Normalize } from "@/lib/documents";
import { InvalidContentError } from "./errors";
import type { Kind } from "./kinds";

export const DEFAULT_PREFIX: Partial<Record<Kind, string>> = {
  invoice: "INV-",
  credit_note: "CN-",
  debit_note: "DN-",
  proforma: "PF-",
  quote: "QTE-",
};

const SENTINEL = 987654321;
const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

interface TakenNumber {
  counter: number;
  issuer: string;
}

export type SeriesFormat = Pick<
  typeof documentSeries.$inferSelect,
  "prefix" | "digitCount" | "includeYear" | "pattern"
>;

/**
 * Reads the counter out of a stored number, however the source wrote it: the
 * series' own format ("INV-0057"), series and number apart ("INV 57"), a series
 * written twice ("INV INV-0057") or the bare number ("57"). Compared normalised
 * like the matching of documents; null when the number is not of this series.
 */
function counterReader(
  normalizeDocumentNumber: typeof Normalize,
  row: SeriesFormat,
  year?: number,
  month?: number,
): (stored: string) => number | null {
  const text = formatInvoiceNumber({
    prefix: row.prefix,
    nextNumber: SENTINEL,
    digitCount: row.digitCount,
    includeYear: row.includeYear,
    pattern: row.pattern,
    year,
    month,
  });
  const at = text.indexOf(String(SENTINEL));
  if (at < 0) return () => null;
  const before = normalizeDocumentNumber(text.slice(0, at));
  const after = normalizeDocumentNumber(text.slice(at + 9));
  const escape = (t: string) => t.replace(REGEX_SPECIALS, "\\$&");
  const series = normalizeDocumentNumber(
    text.slice(0, at).replace(/[-\d]+$/, ""),
  );
  const full = new RegExp(
    `^(?:${escape(series)})?${escape(before)}([1-9][0-9]{0,8})${escape(after)}$`,
  );
  return (stored) => {
    const key = normalizeDocumentNumber(stored);
    const hit = full.exec(key) ?? /^([1-9][0-9]{0,8})$/.exec(key);
    return hit ? Number(hit[1]) : null;
  };
}

/** The numbers of the kind that are in use, as counters of this series. */
async function takenNumbers(
  db: Db,
  orgId: string,
  kind: Kind,
  read: (stored: string) => number | null,
  only?: number,
): Promise<TakenNumber[]> {
  const rows = await db
    .select({ number: documents.number, issuer: documents.issuer })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.kind, kind),
        sql`${documents.number} is not null`,
        sql`not (${documents.issuer} = 'external' and ${documents.status} = 'void')`,
        only === undefined
          ? undefined
          : sql`${documents.number} like ${`%${only}%`}`,
      ),
    );
  const found: TakenNumber[] = [];
  for (const r of rows) {
    const counter = r.number === null ? null : read(r.number);
    if (counter !== null) found.push({ counter, issuer: r.issuer });
  }
  return found;
}

/**
 * The first counter at or above `from` that no document of this organisation
 * and kind holds (compared normalised). A number issued elsewhere is passed
 * over by jumping past the highest of those; a number typed by hand here moves
 * on one, so one high number does not tear a hole.
 */
async function firstFreeCounter(
  db: Db,
  orgId: string,
  kind: Kind,
  read: (stored: string) => number | null,
  from: number,
): Promise<number> {
  let counter = from;
  for (;;) {
    const same = (await takenNumbers(db, orgId, kind, read, counter)).filter(
      (t) => t.counter === counter,
    );
    if (same.length === 0) break;
    counter = same.some((t) => t.issuer === "external")
      ? Math.max(
          ...(await takenNumbers(db, orgId, kind, read))
            .filter((t) => t.issuer === "external")
            .map((t) => t.counter),
        ) + 1
      : counter + 1;
  }
  return counter;
}

async function pickSeries(
  db: Db,
  orgId: string,
  kind: Kind,
  seriesId?: string | null,
): Promise<string> {
  if (seriesId) {
    const [found] = await db
      .select({ id: documentSeries.id })
      .from(documentSeries)
      .where(
        and(
          eq(documentSeries.orgId, orgId),
          eq(documentSeries.kind, kind),
          eq(documentSeries.id, seriesId),
        ),
      );
    if (!found) {
      throw new InvalidContentError(
        "unknown_series",
        "Number series not found",
      );
    }
    return seriesId;
  }
  const prefix = DEFAULT_PREFIX[kind];
  if (!prefix) throw new Error(`${kind} has no number series`);
  const all = await db
    .select({ id: documentSeries.id, isDefault: documentSeries.isDefault })
    .from(documentSeries)
    .where(and(eq(documentSeries.orgId, orgId), eq(documentSeries.kind, kind)));
  const chosen =
    all.find((s) => s.isDefault) ?? (all.length === 1 ? all[0] : undefined);
  if (chosen) return chosen.id;
  if (all.length > 0) {
    throw new InvalidContentError(
      "series_required",
      "There are several number series and none is the default: name one",
    );
  }
  await db
    .insert(documentSeries)
    .values({ orgId, kind, prefix, isDefault: true })
    .onConflictDoNothing();
  const [created] = await db
    .select({ id: documentSeries.id })
    .from(documentSeries)
    .where(
      and(
        eq(documentSeries.orgId, orgId),
        eq(documentSeries.kind, kind),
        eq(documentSeries.isDefault, true),
      ),
    );
  return created.id;
}

/**
 * The counter the next issue would get, read-only: the same skipping
 * allocateNumber does, over the numbers already stored, without locking or
 * moving the series counter. The issue would format it with the series' format
 * and the issue date's year and month. With no series yet, the counter starts
 * at 1. `format` previews a format that is not stored yet, in place of the
 * series' own; the counter still starts where the series stands.
 */
export async function nextNumber(
  db: Db,
  orgId: string,
  kind: Kind,
  issueDate?: string,
  format?: SeriesFormat,
): Promise<number> {
  const all = await db
    .select({
      id: documentSeries.id,
      isDefault: documentSeries.isDefault,
      nextNumber: documentSeries.nextNumber,
      prefix: documentSeries.prefix,
      digitCount: documentSeries.digitCount,
      includeYear: documentSeries.includeYear,
      pattern: documentSeries.pattern,
    })
    .from(documentSeries)
    .where(and(eq(documentSeries.orgId, orgId), eq(documentSeries.kind, kind)));
  // The only series of a kind counts as the default, as in pickSeries.
  const row =
    all.find((s) => s.isDefault) ?? (all.length === 1 ? all[0] : undefined);
  const [year, month] = issueDate ? issueDate.split("-").map(Number) : [];
  // Loaded here: documents imports books, so a top-level import is a cycle.
  const { normalizeDocumentNumber } = await import("@/lib/documents");
  const base = format ??
    row ?? {
      prefix: DEFAULT_PREFIX[kind] ?? "",
      digitCount: 4,
      includeYear: false,
      pattern: null,
    };
  const read = counterReader(normalizeDocumentNumber, base, year, month);
  return firstFreeCounter(db, orgId, kind, read, row?.nextNumber ?? 1);
}

/**
 * Claims the next number of a series in the caller's transaction, so a rollback
 * returns it. With no `seriesId` the kind's default series is used (the only one
 * counts as the default; the first use creates it). The year (and month) of the
 * number come from `date` (the document's issue date), not the server clock.
 * A number already in use (compared normalised: "INV 57" and "INV-0057" are one)
 * is passed over: after the highest number issued elsewhere, or one by one past
 * a number typed in here. Lock the
 * document first, then call this (series last).
 */
export async function allocateNumber(
  db: Db,
  orgId: string,
  kind: Kind,
  seriesId?: string | null,
  date?: string,
): Promise<{ seriesId: string; number: string }> {
  const id = await pickSeries(db, orgId, kind, seriesId);
  const [year, month] = date ? date.split("-").map(Number) : [];
  // The update holds the series row until commit, so a second issue waits here.
  const [row] = await db
    .update(documentSeries)
    .set({ nextNumber: sql`${documentSeries.nextNumber} + 1` })
    .where(
      and(
        eq(documentSeries.orgId, orgId),
        eq(documentSeries.kind, kind),
        eq(documentSeries.id, id),
      ),
    )
    .returning();
  if (!row) throw new Error("Number series not found");
  // Loaded here: documents imports books, so a top-level import is a cycle.
  const { normalizeDocumentNumber } = await import("@/lib/documents");
  const read = counterReader(normalizeDocumentNumber, row, year, month);
  const counter = await firstFreeCounter(
    db,
    orgId,
    kind,
    read,
    row.nextNumber - 1,
  );
  if (counter + 1 > row.nextNumber) {
    await db
      .update(documentSeries)
      .set({ nextNumber: counter + 1 })
      .where(
        and(eq(documentSeries.orgId, orgId), eq(documentSeries.id, row.id)),
      );
  }
  return {
    seriesId: row.id,
    number: formatInvoiceNumber({
      prefix: row.prefix,
      nextNumber: counter,
      digitCount: row.digitCount,
      includeYear: row.includeYear,
      pattern: row.pattern,
      year,
      month,
    }),
  };
}
