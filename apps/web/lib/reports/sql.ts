import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { Db } from "@opentab/db";

export type DbInstance = Pick<Db, "execute">;

// drizzle's `db.execute()` returns `RowList[]` for postgres-js but
// `{ rows: RowList[] }` for PGlite. Normalise so test + prod agree.
export function rowsOf(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  if (
    result &&
    typeof result === "object" &&
    Array.isArray((result as { rows?: unknown }).rows)
  ) {
    return (result as { rows: Record<string, unknown>[] }).rows;
  }
  return [];
}

/**
 * Net base-currency amount of a document, excluding VAT. `alias` is a table
 * alias such as "e", or "" for an unaliased table.
 */
export function netBaseAmount(alias: "" | "e" = ""): SQL {
  const p = alias ? `${alias}.` : "";
  return sql.raw(
    `(${p}total::numeric - ${p}tax_amount::numeric) * ${p}exchange_rate::numeric`,
  );
}

/** Amount of a document in the base currency, VAT included. */
export function grossBaseAmount(alias: "" | "e" = ""): SQL {
  const p = alias ? `${alias}.` : "";
  return sql.raw(`${p}total::numeric * ${p}exchange_rate::numeric`);
}
