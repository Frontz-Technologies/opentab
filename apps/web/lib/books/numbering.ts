import { and, eq, sql } from "drizzle-orm";
import { documents, documentSeries } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { formatInvoiceNumber } from "@/lib/sequences";
import { DocumentConflictError, InvalidContentError } from "./errors";
import type { Kind } from "./kinds";

const DEFAULT_PREFIX: Partial<Record<Kind, string>> = {
  invoice: "INV-",
  credit_note: "CN-",
  debit_note: "DN-",
  proforma: "PF-",
  quote: "QTE-",
};

// A number typed in by hand can sit in the way; skip at most this many.
const MAX_SKIPS = 20;
const SENTINEL = 987654321;
const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

/**
 * The highest counter among the numbers already taken in the series' own
 * format (prefix, year and pattern as the series renders them), or null. A
 * synced run of 1 to 57 gives 57, so the next number is 58, not a refusal.
 */
async function highestTaken(
  db: Db,
  orgId: string,
  kind: Kind,
  row: typeof documentSeries.$inferSelect,
  year?: number,
  month?: number,
): Promise<number | null> {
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
  if (at < 0) return null;
  const escape = (t: string) => t.replace(REGEX_SPECIALS, "\\$&");
  const re = `^${escape(text.slice(0, at))}([0-9]{1,9})${escape(text.slice(at + 9))}$`;
  const [found] = await db
    .select({
      high: sql<
        string | null
      >`max(((regexp_match(${documents.number}, ${re}))[1])::bigint)`,
    })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.kind, kind),
        sql`${documents.number} ~ ${re}`,
        sql`not (${documents.issuer} = 'external' and ${documents.status} = 'void')`,
      ),
    );
  return found?.high == null ? null : Number(found.high);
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
 * Claims the next number of a series in the caller's transaction, so a rollback
 * returns it. With no `seriesId` the kind's default series is used (the only one
 * counts as the default; the first use creates it). The year (and month) of the
 * number come from `date` (the document's issue date), not the server clock.
 * A number already taken by a document is skipped, a few times at most. Lock the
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
  for (let skipped = 0; skipped <= MAX_SKIPS; skipped++) {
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
    const number = formatInvoiceNumber({
      prefix: row.prefix,
      nextNumber: row.nextNumber - 1,
      digitCount: row.digitCount,
      includeYear: row.includeYear,
      pattern: row.pattern,
      year,
      month,
    });
    const [taken] = await db
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.orgId, orgId),
          eq(documents.kind, kind),
          eq(documents.number, number),
          sql`not (${documents.issuer} = 'external' and ${documents.status} = 'void')`,
        ),
      )
      .limit(1);
    if (!taken) return { seriesId: row.id, number };
    if (skipped === 0) {
      // The update above holds the series row, so a second issue waits here.
      const high = await highestTaken(db, orgId, kind, row, year, month);
      if (high !== null && high >= row.nextNumber - 1) {
        await db
          .update(documentSeries)
          .set({
            nextNumber: sql`greatest(${documentSeries.nextNumber}, ${high + 1})`,
          })
          .where(
            and(
              eq(documentSeries.orgId, orgId),
              eq(documentSeries.kind, kind),
              eq(documentSeries.id, id),
            ),
          );
      }
    }
  }
  throw new DocumentConflictError("duplicate", "document_org_kind_number_idx");
}
