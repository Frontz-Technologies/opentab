import { sql, type SQL } from "drizzle-orm";
import { KINDS, RECORD_STATUSES, isRecordStatus } from "./kinds";
import { ACTIONS } from "./transitions";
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

/** SQL: a counted credit is linked to the document `alias`, with or without an amount. */
export function hasCreditSql(alias = "document"): SQL<boolean> {
  if (!ALIAS.test(alias)) throw new Error("Invalid alias");
  const a = sql.raw(alias);
  return sql<boolean>`exists (select 1 from document_link cl
    where cl.org_id = ${a}.org_id and cl.to_document_id = ${a}.id and cl.type = 'credits'
      and (select cr.status from document cr
        where cr.org_id = cl.org_id and cr.id = cl.from_document_id) in (${recordStatuses}))`;
}

/** Reports treat a document as settled by credits that reach its payable total less this amount (rounding in the source). */
const FULL_CREDIT_TOLERANCE = "0.05";

/** SQL: the document `alias` has a payable total and its counted credits reach it within the tolerance. */
export function fullyCreditedSql(alias = "document"): SQL {
  const credited = creditedSql(alias);
  const a = sql.raw(alias);
  return sql`(${a}.payable_total > 0 AND ${credited} > 0 AND ${credited} >= ${a}.payable_total - ${sql.raw(FULL_CREDIT_TOLERANCE)})`;
}

/** SQL: greatest(payable - paid - credited, 0) of the document `alias`, two decimals. */
export function openBalanceSql(alias = "document"): SQL {
  const a = sql.raw(alias);
  return sql`(CASE WHEN ${fullyCreditedSql(alias)} THEN 0 ELSE greatest(${a}.payable_total - ${a}.paid_total - ${creditedSql(alias)}, 0) END)::numeric(15,2)`;
}

/** The same rule in TypeScript; `credits` are the amounts of the counted links (null reduces nothing). */
export function openBalance(input: {
  payableTotal: string;
  paidTotal: string;
  credits: (string | null)[];
}): string {
  const credited = input.credits.reduce(
    (sum, amount) => (amount === null ? sum : sum.plus(amount)),
    new Money(0),
  );
  const open = new Money(input.payableTotal)
    .minus(input.paidTotal)
    .minus(credited);
  const settled =
    credited.gt(0) &&
    credited.gte(new Money(input.payableTotal).minus(FULL_CREDIT_TOLERANCE));
  return (settled || open.isNegative() ? new Money(0) : open).toFixed(2);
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

const PAYABLE: readonly string[] = KINDS.filter((k) =>
  ACTIONS[k].some((e) => e.action === "record_payment"),
);

export const isPayableKind = (kind: string): boolean => PAYABLE.includes(kind);

/**
 * The open balance and payment state a stored document shows, or null where
 * neither applies: kind and status are filtered first, so a credit note, a
 * draft, a void or a deleted invoice never reads "unpaid" with an amount open.
 */
export function balanceOf(
  doc: {
    kind: string;
    status: string;
    deletedAt: Date | null;
    payableTotal: string;
    paidTotal: string;
  },
  credited: string,
): {
  openBalance: string;
  paymentState: ReturnType<typeof paymentState>;
} | null {
  if (doc.deletedAt || !isRecordStatus(doc.status)) return null;
  if (!PAYABLE.includes(doc.kind)) return null;
  const open = openBalance({
    payableTotal: doc.payableTotal,
    paidTotal: doc.paidTotal,
    credits: [credited],
  });
  return {
    openBalance: open,
    paymentState: paymentState({
      payableTotal: doc.payableTotal,
      paidTotal: doc.paidTotal,
      openBalance: open,
      credited,
    }),
  };
}
