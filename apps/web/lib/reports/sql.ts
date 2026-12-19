import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { INVOICE_STATUS } from "@opentab/db/schema";
import { REVENUE_CREDIT_NOTE_STATUSES } from "./basis";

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
 * Net base-currency amount of a document, excluding VAT. `alias` is a table
 * alias such as "e", or "" for an unaliased table.
 */
export function netBaseAmount(alias: "" | "e" = ""): SQL {
  const p = alias ? `${alias}.` : "";
  return sql.raw(
    `(${p}total::numeric - ${p}tax_amount::numeric) * ${p}exchange_rate::numeric`,
  );
}

const CANCELLED = INVOICE_STATUS.CANCELLED;
const COUNTED_CREDIT_NOTES = REVENUE_CREDIT_NOTE_STATUSES.map((s) =>
  Math.trunc(s),
).join(", ");

/**
 * Full credit: counted notes (same org and currency) reach the total, less
 * FULL_CREDIT_TOLERANCE. Other-currency notes do not count. `ref` is the invoice's table or alias.
 */
// Credit counts as full up to this much short of the total. Net prices
// re-entered from a VAT-inclusive total round a few cents under.
export const FULL_CREDIT_TOLERANCE = "0.05";

/** SQL text: sum of the counted credit notes of invoice `ref` (same org and currency). */
function creditedSum(ref: string): string {
  return `(SELECT COALESCE(SUM(cn.total::numeric), 0) FROM credit_note cn
    WHERE cn.invoice_id = ${ref}.id
      AND cn.org_id = ${ref}.org_id
      AND cn.currency_code = ${ref}.currency_code
      AND cn.status IN (${COUNTED_CREDIT_NOTES}))`;
}

/** What the counted credit notes of invoice `ref` add up to, in its currency. */
export function creditedAmount(ref: "invoice"): SQL {
  return sql.raw(creditedSum(ref));
}

function fullyCredited(ref: string): string {
  return `(${ref}.total::numeric > 0 AND ${creditedSum(ref)} > 0 AND ${creditedSum(ref)} >= ${ref}.total::numeric - ${FULL_CREDIT_TOLERANCE})`;
}

/**
 * Amount still owed on invoice `ref`, floored at zero. A fully credited invoice
 * owes nothing, so no rounding cent stays open.
 */
export function openBalance(ref: "invoice"): SQL {
  return sql.raw(
    `(CASE WHEN ${fullyCredited(ref)} THEN 0 ELSE GREATEST(${ref}.balance::numeric - ${creditedSum(ref)}, 0) END)`,
  );
}

/**
 * Counts in revenue and VAT: counted status, or cancelled and fully credited. A
 * fully credited cancelled invoice still counts in its own period.
 */
export function invoiceCounts(ref: "invoice" | "i", statuses: SQL): SQL {
  return sql`(${sql.raw(`${ref}.status`)} IN (${statuses}) OR (${sql.raw(`${ref}.status = ${CANCELLED} AND ${fullyCredited(ref)}`)}))`;
}

/**
 * Counts unless its invoice is cancelled and not fully credited. `ref` is the
 * credit note's table name or alias.
 */
export function creditNoteCounts(ref: "credit_note" | "c"): SQL {
  return sql.raw(
    `(${ref}.invoice_id IS NULL OR NOT EXISTS (SELECT 1 FROM invoice linked WHERE linked.id = ${ref}.invoice_id AND linked.status = ${CANCELLED} AND NOT ${fullyCredited("linked")}))`,
  );
}

/** Amount of a document in the base currency, VAT included. */
export function grossBaseAmount(alias: "" | "e" = ""): SQL {
  const p = alias ? `${alias}.` : "";
  return sql.raw(`${p}total::numeric * ${p}exchange_rate::numeric`);
}
