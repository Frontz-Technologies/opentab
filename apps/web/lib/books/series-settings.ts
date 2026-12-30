import { and, eq, sql } from "drizzle-orm";
import { documentSeries } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { DEFAULT_PREFIX } from "./numbering";
import type { Kind } from "./kinds";

/** The organisation's default series of the kind, or null when it has none. */
export async function readSeries(db: Db, orgId: string, kind: Kind) {
  const [row] = await db
    .select()
    .from(documentSeries)
    .where(
      and(
        eq(documentSeries.orgId, orgId),
        eq(documentSeries.kind, kind),
        eq(documentSeries.isDefault, true),
      ),
    );
  return row ?? null;
}

export interface SeriesFields {
  prefix?: string;
  digitCount?: number;
  includeYear?: boolean;
  pattern?: string | null;
}

/**
 * Stores the organisation's default series of the kind in one statement, so two
 * first saves cannot race: an undefined field keeps the inserted default, and the
 * update sets only the fields that were sent. The counter next_number is never
 * written here.
 */
export async function saveSeries(
  db: Db,
  orgId: string,
  kind: Kind,
  fields: SeriesFields,
) {
  const set: Partial<typeof documentSeries.$inferInsert> = {};
  if (fields.prefix !== undefined) set.prefix = fields.prefix;
  if (fields.digitCount !== undefined) set.digitCount = fields.digitCount;
  if (fields.includeYear !== undefined) set.includeYear = fields.includeYear;
  if (fields.pattern !== undefined) set.pattern = fields.pattern;
  // No field sent: set the key itself, so the row is still returned.
  if (Object.keys(set).length === 0) set.kind = kind;
  const [row] = await db
    .insert(documentSeries)
    .values({
      orgId,
      kind,
      // A kind without a prefix (bill, supplier_credit) fails the table's kind check anyway.
      prefix: fields.prefix ?? DEFAULT_PREFIX[kind]!,
      isDefault: true,
      digitCount: fields.digitCount,
      includeYear: fields.includeYear,
      pattern: fields.pattern,
    })
    .onConflictDoUpdate({
      target: [documentSeries.orgId, documentSeries.kind],
      targetWhere: sql`${documentSeries.isDefault}`,
      set,
    })
    .returning();
  return row;
}
