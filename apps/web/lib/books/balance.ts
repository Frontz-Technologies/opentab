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
 */
export function creditedSql(alias = "document"): SQL {
  if (!ALIAS.test(alias)) throw new Error("Invalid alias");
  const a = sql.raw(alias);
  return sql`coalesce((select sum(cl.amount) from document_link cl
    join document cr on cr.org_id = cl.org_id and cr.id = cl.from_document_id
    where cl.org_id = ${a}.org_id and cl.to_document_id = ${a}.id
      and cl.type = 'credits' and cr.status in (${recordStatuses})), 0)`;
}

/** SQL: greatest(payable - paid - credited, 0) of the document `alias`, two decimals. */
export function openBalanceSql(alias = "document"): SQL {
  const a = sql.raw(alias);
  return sql`greatest(${a}.payable_total - ${a}.paid_total - ${creditedSql(alias)}, 0)::numeric(15,2)`;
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

const PAYABLE: readonly string[] = KINDS.filter((k) =>
  ACTIONS[k].some((e) => e.action === "record_payment"),
);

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
