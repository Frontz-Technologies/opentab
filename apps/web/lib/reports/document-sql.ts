import { sql, type SQL } from "drizzle-orm";
import {
  COUNTED_STATUSES,
  PURCHASE_KINDS,
  REVENUE_KINDS,
  SIGN,
  fullyCreditedSql,
  type Kind,
} from "@/lib/books";

/**
 * Counting rules over the `document` table, written over the kind lists and
 * signs of lib/books/basis.ts. Every fragment reads the table as alias `d`.
 * Kinds, statuses and signs are code constants, never user input.
 */

const quoted = (values: readonly string[]): SQL =>
  sql.raw(values.map((v) => `'${v}'`).join(", "));

export const statusesOf = (kinds: readonly Kind[]): string[] => [
  ...new Set(kinds.flatMap((k) => COUNTED_STATUSES[k])),
];

/**
 * The void invoices and debit notes that credits do not cover in full: one uncorrelated
 * subquery, worked out once per query (once per target), not once per credit and link.
 */
const uncoveredIds = (orgId: string): SQL => sql`ARRAY(SELECT t.id
  FROM document t
  WHERE t.org_id = ${orgId} AND t.kind IN (${quoted(OWED_KINDS)}) AND t.status = 'void'
    AND NOT ${fullyCreditedSql("t")})`;

/**
 * The part (0 to 1) of a credit note `d` that belongs to documents that still count:
 * its link amounts to a void document not credited in full, as a part of the credit's
 * own total, drop out. Links without any amount count whole when any target counts;
 * a credit without links counts whole.
 */
const creditShare = (orgId: string): SQL => {
  const out = sql`l.to_document_id = ANY(${uncoveredIds(orgId)})`;
  return sql`COALESCE((SELECT CASE WHEN SUM(l.amount) > 0
      THEN GREATEST(1 - COALESCE(SUM(l.amount) FILTER (WHERE ${out}), 0) / NULLIF(d.payable_total, 0), 0)
      ELSE (BOOL_OR(NOT ${out}))::int END
    FROM document_link l
    WHERE l.org_id = d.org_id AND l.from_document_id = d.id AND l.type = 'credits'), 1)`;
};

/** SQL: 1 or -1 by the kind of `d`; a credit note carries its share, so a sum of `sign * amount` is right. */
export const signSql = (org: string): SQL =>
  sql`(CASE d.kind ${sql.join(
    [...REVENUE_KINDS, ...PURCHASE_KINDS].map((k) =>
      k === "credit_note"
        ? sql`WHEN 'credit_note' THEN ${sql.raw(String(SIGN[k]))} * ${creditShare(org)}`
        : sql.raw(`WHEN '${k}' THEN ${SIGN[k]}`),
    ),
    sql` `,
  )} ELSE 0 END)`;

/**
 * Net base-currency amount: the lines without VAT. A purchase adds its other taxes
 * and fees (a cost); a sale does not (stamp duty and fees are no revenue).
 * Withholding is never deducted.
 */
export const docNet: SQL = sql.raw(
  "(d.tax_exclusive_total + CASE WHEN d.direction = 'purchase' THEN d.other_tax_total ELSE 0 END) * d.exchange_rate",
);

/** The same with VAT, for purchases. */
export const docGross: SQL = sql.raw(
  "(d.tax_inclusive_total + d.other_tax_total) * d.exchange_rate",
);

/** SQL: the document column, only when `d` has no contact (such documents are grouped by name and tax id). */
export const noContact = (column: string): SQL =>
  sql.raw(`CASE WHEN d.contact_id IS NULL THEN ${column} END`);

/** SQL: the name of the client of `d` (needs `contact c`): the contact's current name, else the name or tax id on the document. */
export const clientName: SQL = sql`COALESCE(c.display_name,
  NULLIF(${noContact("d.counterparty_name")}, ''), NULLIF(${noContact("d.counterparty_tax_id")}, ''), '')`;

/**
 * Common filter of a side: organisation, direction, kinds, not deleted, and the
 * date column between the two days.
 */
export function docScope(
  side: "sale" | "purchase",
  orgId: string,
  start: string | null,
  end: string | null,
  kinds: readonly Kind[] = side === "sale" ? REVENUE_KINDS : PURCHASE_KINDS,
): SQL {
  const range =
    start && end ? sql`AND d.issue_date BETWEEN ${start} AND ${end}` : sql``;
  return sql`d.org_id = ${orgId} AND d.direction = ${side}
    AND d.kind IN (${quoted(kinds)}) AND d.deleted_at IS NULL ${range}`;
}

/**
 * The lines of one document and the VAT row of one line, as two lateral lookups
 * over the tables read as aliases `l` and `t`. Each document looks up only its
 * own lines, each line only its own VAT row. The `OFFSET 0` in each lookup is
 * what keeps the planner from turning it into a join over all lines of the
 * organisation when the statistics are stale (a fresh bulk import has none):
 * without it the planner may start from every line instead of the document.
 */
export const docLineVat: SQL = sql`CROSS JOIN LATERAL (
    SELECT x.org_id, x.document_id, x.id, x.net_amount
    FROM document_line x
    WHERE x.org_id = d.org_id AND x.document_id = d.id OFFSET 0) l
  LEFT JOIN LATERAL (
    SELECT y.rate, y.base_amount, y.amount
    FROM document_line_tax y
    WHERE y.org_id = l.org_id AND y.document_id = l.document_id
      AND y.line_id = l.id AND y.tax_type = 'vat' OFFSET 0) t ON true`;

/**
 * Revenue rule: an issued document counts; a void invoice counts only when issued
 * credits cover it; a credit counts by its share (zero when every document it
 * credits is void and not covered).
 */
export const revenueCounts = (org: string): SQL => sql`(
  (d.status IN (${quoted(statusesOf(REVENUE_KINDS))}) AND ${signSql(org)} <> 0)
  OR (${signSql(org)} > 0 AND d.status = 'void' AND ${fullyCreditedSql("d")}))`;

/** Kinds that add to a total and can be owed: invoices and debit notes. */
export const OWED_KINDS: readonly Kind[] = REVENUE_KINDS.filter(
  (k) => SIGN[k] > 0,
);

/** SQL: the document `d` is in a status in which an invoice or debit note is owed. */
export const owedStatus: SQL = sql`d.status IN (${quoted(statusesOf(OWED_KINDS))})`;

/** Purchase rule: a booked document counts. */
export const purchaseCounts: SQL = sql`d.status IN (${quoted(statusesOf(PURCHASE_KINDS))})`;
