import { sql, type SQL } from "drizzle-orm";
import { RECORD_STATUSES } from "./kinds";
import { Money } from "./money";

const recordStatuses = sql.join(
  RECORD_STATUSES.map((s) => sql`${s}`),
  sql`, `,
);

const ALIAS = /^[a-z_][a-z0-9_]*$/;

/**
 * SQL: the sum of the link amounts of counted credits that credit the document
 * `alias` (a link without an amount adds nothing). Same rule as creditedAmount (credits.ts): issued or booked.
 * The links of the document come first (index on to_document_id) and each credit is looked up by key:
 * a join the planner may start from `document` scans every document per row when a table has no statistics.
 */
export function creditedSql(alias = "document"): SQL {
  if (!ALIAS.test(alias)) throw new Error("Invalid alias");
  const a = sql.raw(alias);
  return sql`coalesce((select sum(cl.amount) from document_link cl
    where cl.org_id = ${a}.org_id and cl.to_document_id = ${a}.id and cl.type = 'credits'
      and (select cr.status from document cr
        where cr.org_id = cl.org_id and cr.id = cl.from_document_id) in (${recordStatuses})), 0)`;
}

/** Reports treat a document as settled by credits that reach its payable total less this amount (rounding in the source). */
const FULL_CREDIT_TOLERANCE = "0.05";

/** SQL: the document `alias` has a payable total and its counted credits reach it within the tolerance. */
export function fullyCreditedSql(alias = "document"): SQL {
  const credited = creditedSql(alias);
  const a = sql.raw(alias);
  return sql`(${a}.payable_total > 0 AND ${credited} > 0 AND ${credited} >= ${a}.payable_total - ${sql.raw(FULL_CREDIT_TOLERANCE)})`;
}

/** SQL: 0 when credits settle the document `alias`, else greatest(payable - paid - credited, 0); two decimals. */
export function openBalanceSql(alias = "document"): SQL {
  const a = sql.raw(alias);
  return sql`(CASE WHEN ${fullyCreditedSql(alias)} THEN 0
    ELSE greatest(${a}.payable_total - ${a}.paid_total - ${creditedSql(alias)}, 0) END)::numeric(15,2)`;
}

/** The same rule in TypeScript; `credits` are the amounts of the counted links (null reduces nothing). The tolerance is for credits only. */
export function openBalance(input: {
  payableTotal: string;
  paidTotal: string;
  credits: (string | null)[];
}): string {
  const credited = input.credits.reduce(
    (sum, amount) => (amount === null ? sum : sum.plus(amount)),
    new Money(0),
  );
  const payable = new Money(input.payableTotal);
  if (
    payable.gt(0) &&
    credited.gt(0) &&
    credited.gte(payable.minus(FULL_CREDIT_TOLERANCE))
  ) {
    return "0.00";
  }
  const open = payable.minus(input.paidTotal).minus(credited);
  return (open.isNegative() ? new Money(0) : open).toFixed(2);
}

/**
 * Derived, never stored. `credited` when a credit settled it and nothing was
 * paid, `paid` only with a paid amount, `nothing_due` for a zero total.
 */
export function paymentState(input: {
  payableTotal: string;
  paidTotal: string;
  openBalance: string;
  credited: string;
}): "paid" | "credited" | "nothing_due" | "partly_paid" | "unpaid" {
  if (new Money(input.payableTotal).isZero()) return "nothing_due";
  const paid = new Money(input.paidTotal).gt(0);
  if (new Money(input.openBalance).isZero()) {
    if (paid) return "paid";
    if (new Money(input.credited).gt(0)) return "credited";
    return "unpaid";
  }
  return paid ? "partly_paid" : "unpaid";
}
