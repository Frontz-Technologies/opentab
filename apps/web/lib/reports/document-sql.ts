import { sql, type SQL } from "drizzle-orm";
import {
  COUNTED_STATUSES,
  PURCHASE_KINDS,
  REVENUE_KINDS,
  SIGN,
  creditedSql,
  type Kind,
} from "@/lib/books";
import { FULL_CREDIT_TOLERANCE } from "./sql";

/**
 * Counting rules over the `document` table, written over the kind lists and
 * signs of lib/books/basis.ts. Every fragment reads the table as alias `d`.
 * Kinds, statuses and signs are code constants, never user input.
 */

const quoted = (values: readonly string[]): SQL =>
  sql.raw(values.map((v) => `'${v}'`).join(", "));

const statusesOf = (kinds: readonly Kind[]): string[] => [
  ...new Set(kinds.flatMap((k) => COUNTED_STATUSES[k])),
];

/** SQL: 1 or -1 by the kind of `d`. */
export const signSql: SQL = sql.raw(
  `(CASE d.kind ${[...REVENUE_KINDS, ...PURCHASE_KINDS]
    .map((k) => `WHEN '${k}' THEN ${SIGN[k]}`)
    .join(" ")} ELSE 0 END)`,
);

/** Net base-currency amount: lines without VAT, plus stamp, fees and other taxes (a cost, not VAT). Withholding is not deducted. */
export const docNet: SQL = sql.raw(
  "(d.tax_exclusive_total + d.other_tax_total) * d.exchange_rate",
);

/** The same with VAT. */
export const docGross: SQL = sql.raw(
  "(d.tax_inclusive_total + d.other_tax_total) * d.exchange_rate",
);

/** A void document credited in full by issued credits: the credits reach payable less the tolerance. */
const fullyCredited = (alias: string): SQL => {
  const credited = creditedSql(alias);
  const a = sql.raw(alias);
  return sql`(${a}.payable_total > 0 AND ${credited} > 0 AND ${credited} >= ${a}.payable_total - ${sql.raw(FULL_CREDIT_TOLERANCE)})`;
};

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
 * Revenue rule: an issued document counts; a void invoice counts only when
 * issued credits cover it; a credit counts unless every document it credits is
 * void and not covered (a credit without a link counts).
 */
export const revenueCounts: SQL = sql`(
  (d.status IN (${quoted(statusesOf(REVENUE_KINDS))}) AND (${signSql} > 0 OR
    NOT EXISTS (SELECT 1 FROM document_link l
      WHERE l.org_id = d.org_id AND l.from_document_id = d.id AND l.type = 'credits')
    OR EXISTS (SELECT 1 FROM document_link l
      JOIN document t ON t.org_id = l.org_id AND t.id = l.to_document_id
      WHERE l.org_id = d.org_id AND l.from_document_id = d.id AND l.type = 'credits'
        AND NOT (t.status = 'void' AND NOT ${fullyCredited("t")}))))
  OR (${signSql} > 0 AND d.status = 'void' AND ${fullyCredited("d")}))`;

/** Kinds that add to a total and can be owed: invoices and debit notes. */
export const OWED_KINDS: readonly Kind[] = REVENUE_KINDS.filter(
  (k) => SIGN[k] > 0,
);

/** Purchase rule: a booked document counts. */
export const purchaseCounts: SQL = sql`d.status IN (${quoted(statusesOf(PURCHASE_KINDS))})`;
