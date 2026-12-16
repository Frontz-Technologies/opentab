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

const CANCELLED = INVOICE_STATUS.CANCELLED;
const COUNTED_CREDIT_NOTES = REVENUE_CREDIT_NOTE_STATUSES.map((s) =>
  Math.trunc(s),
).join(", ");

/**
 * The invoice is credited in full: its counted credit notes (same
 * organisation, in the invoice's own currency) add up to its total, to the
 * cent. A note in another currency does not count towards it. `ref` is the invoice's table name or alias.
 */
// Credit counts as full up to this much short of the invoice total. The credit
// note form takes net prices, so a VAT-inclusive total re-entered as net can
// land a few cents under it after rounding (1,250.00 gives 1,249.99).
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
 * What the client still owes on invoice `ref`: the stored balance minus the
 * counted credit notes, never below zero. A fully credited invoice (within
 * the tolerance above) owes nothing, so a rounding cent never stays open.
 * Computed on read: nothing is stored or rewritten.
 */
export function openBalance(ref: "invoice"): SQL {
  return sql.raw(
    `(CASE WHEN ${fullyCredited(ref)} THEN 0 ELSE GREATEST(${ref}.balance::numeric - ${creditedSum(ref)}, 0) END)`,
  );
}

/**
 * Condition for an invoice that counts in the revenue and VAT queries: one in
 * the counted statuses, or a cancelled one that is credited in full. That
 * one keeps counting in its own period, and its credit notes count in
 * theirs. Any other cancelled invoice counts as nothing.
 */
export function invoiceCounts(ref: "invoice" | "i", statuses: SQL): SQL {
  return sql`(${sql.raw(`${ref}.status`)} IN (${statuses}) OR (${sql.raw(`${ref}.status = ${CANCELLED} AND ${fullyCredited(ref)}`)}))`;
}

/**
 * Condition for a credit note that counts: it has no invoice, or its invoice
 * is not cancelled, or its invoice is cancelled but credited in full (then
 * the invoice counts too). A note of any other cancelled invoice counts as
 * nothing. `ref` is the credit note's table name or alias in the query.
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
