import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { INVOICE_STATUS } from "@opentab/db/schema";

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

/** SQL list of integer status constants. They are never user input. */
export const inList = (ids: readonly number[]): SQL =>
  sql.raw(ids.map((id) => Math.trunc(id)).join(", "));

/**
 * Amount of a document in the base currency, without VAT:
 * `(total - tax_amount) * exchange_rate`. `alias` is a table alias constant
 * such as "e", or empty for an unaliased table.
 */
export function netBaseAmount(alias: "" | "e" = ""): SQL {
  const p = alias ? `${alias}.` : "";
  return sql.raw(
    `(${p}total::numeric - ${p}tax_amount::numeric) * ${p}exchange_rate::numeric`,
  );
}

/**
 * Condition for a credit note that still counts: it is skipped when the
 * invoice it credits is cancelled, because that invoice is no longer counted
 * either. `ref` is the credit note's table name or alias in the query.
 */
export function creditNoteOfLiveInvoice(ref: "credit_note" | "c"): SQL {
  return sql.raw(
    `NOT EXISTS (SELECT 1 FROM invoice linked WHERE linked.id = ${ref}.invoice_id AND linked.status = ${INVOICE_STATUS.CANCELLED})`,
  );
}

/** Amount of a document in the base currency, VAT included. */
export function grossBaseAmount(alias: "" | "e" = ""): SQL {
  const p = alias ? `${alias}.` : "";
  return sql.raw(`${p}total::numeric * ${p}exchange_rate::numeric`);
}
