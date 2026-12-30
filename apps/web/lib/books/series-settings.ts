import { and, eq } from "drizzle-orm";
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
 * Stores the organisation's default series of the kind in two statements: the
 * insert gives way to a row another save has just made, and the update waits
 * for it. The update sets only the fields that were sent, so an undefined
 * field keeps its stored value and a null pattern clears the pattern. The
 * counter next_number is never written here.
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
  await db
    .insert(documentSeries)
    .values({
      orgId,
      kind,
      // A kind without a prefix (bill, supplier_credit) fails the table's kind check anyway.
      prefix: DEFAULT_PREFIX[kind]!,
      isDefault: true,
    })
    .onConflictDoNothing();
  if (Object.keys(set).length === 0) return readSeries(db, orgId, kind);
  const [row] = await db
    .update(documentSeries)
    .set(set)
    .where(
      and(
        eq(documentSeries.orgId, orgId),
        eq(documentSeries.kind, kind),
        eq(documentSeries.isDefault, true),
      ),
    )
    .returning();
  return row;
}
