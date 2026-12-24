import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { BALANCE_CREDIT_KINDS, COUNTED_STATUSES } from "./basis";
import { Money } from "./money";

const ALIAS = /^[a-z_][a-z0-9_]*$/;

/**
 * SQL: the sum of the link amounts of counted credits that credit the document
 * `alias` (a link without an amount adds nothing). The kind and status lists
 * are the constants of basis.ts, never input.
 */
export function creditedSql(alias = "document"): SQL {
  if (!ALIAS.test(alias)) throw new Error("Invalid alias");
  const a = sql.raw(alias);
  const counted = sql.join(
    BALANCE_CREDIT_KINDS.map(
      (kind) =>
        sql`(cr.kind = ${sql.raw(`'${kind}'`)} and cr.status in (${sql.join(
          COUNTED_STATUSES[kind].map((s) => sql.raw(`'${s}'`)),
          sql`, `,
        )}))`,
    ),
    sql` or `,
  );
  return sql`coalesce((select sum(cl.amount) from document_link cl
    join document cr on cr.org_id = cl.org_id and cr.id = cl.from_document_id
    where cl.org_id = ${a}.org_id and cl.to_document_id = ${a}.id
      and cl.type = 'credits' and cr.deleted_at is null and (${counted})), 0)`;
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

/** Derived, never stored: paid, partly_paid or unpaid. */
export function paymentState(input: {
  payableTotal: string;
  paidTotal: string;
  openBalance: string;
}): "paid" | "partly_paid" | "unpaid" {
  if (
    new Money(input.openBalance).isZero() &&
    new Money(input.payableTotal).gt(0)
  )
    return "paid";
  return new Money(input.paidTotal).gt(0) ? "partly_paid" : "unpaid";
}

/** Credited amount per document, read with the same rule as openBalanceSql. */
export async function loadCredited(
  db: Db,
  orgId: string,
  ids: string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: documents.id, credited: sql<string>`${creditedSql()}` })
    .from(documents)
    .where(and(eq(documents.orgId, orgId), inArray(documents.id, ids)));
  return new Map(rows.map((r) => [r.id, r.credited]));
}
