import { and, eq, sql } from "drizzle-orm";
import { documentSeries } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { formatInvoiceNumber } from "@/lib/sequences";
import type { Kind } from "./kinds";

export const DEFAULT_PREFIX: Partial<Record<Kind, string>> = {
  invoice: "INV-",
  credit_note: "CN-",
  debit_note: "DN-",
  proforma: "PF-",
  quote: "QTE-",
};

/**
 * Claims the next number of a series in the caller's transaction, so a rollback
 * returns it. With no `seriesId` the kind's default series is used and created on
 * first use. Lock the document first, then call this (series last).
 */
export async function allocateNumber(
  db: Db,
  orgId: string,
  kind: Kind,
  seriesId?: string | null,
): Promise<{ seriesId: string; number: string }> {
  const prefix = DEFAULT_PREFIX[kind];
  if (!prefix) throw new Error(`${kind} has no number series`);
  if (!seriesId) {
    await db
      .insert(documentSeries)
      .values({ orgId, kind, prefix, isDefault: true })
      .onConflictDoNothing();
  }
  const [row] = await db
    .update(documentSeries)
    .set({ nextNumber: sql`${documentSeries.nextNumber} + 1` })
    .where(
      and(
        eq(documentSeries.orgId, orgId),
        eq(documentSeries.kind, kind),
        seriesId
          ? eq(documentSeries.id, seriesId)
          : eq(documentSeries.isDefault, true),
      ),
    )
    .returning();
  if (!row) throw new Error("Number series not found");
  return {
    seriesId: row.id,
    number: formatInvoiceNumber({
      prefix: row.prefix,
      nextNumber: row.nextNumber - 1,
      digitCount: row.digitCount,
      includeYear: row.includeYear,
      pattern: row.pattern,
    }),
  };
}
