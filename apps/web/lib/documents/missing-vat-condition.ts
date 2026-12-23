import { and, eq, notExists, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import {
  contacts,
  documentFlags,
  expenseItems,
  expenses,
  organisations,
  DOCUMENT_FLAG_KIND,
} from "@opentab/db/schema";
import { vatStatedBySource } from "./vat-stated";

/** Builds subqueries only; nothing here runs, so it needs no connection. */
const qb = new QueryBuilder();

/**
 * Missing-VAT rule as a condition on `expenses`: items exist, all at zero rate,
 * supplier domestic (unknown country counts as domestic), no "no VAT"
 * confirmation, no myDATA record stating VAT 0. Callers add the org scope.
 */
export function missingVatCondition(
  orgId: string,
  /** Also match an expense already confirmed, so a second confirm stays idempotent. */
  options: { includeConfirmed?: boolean } = {},
): SQL {
  const confirmedNoVat = qb
    .select({ one: sql`1` })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.expenseId, expenses.id),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
      ),
    );
  const hasItem = qb
    .select({ one: sql`1` })
    .from(expenseItems)
    .where(eq(expenseItems.expenseId, expenses.id));
  const hasTax = qb
    .select({ one: sql`1` })
    .from(expenseItems)
    .where(
      and(
        eq(expenseItems.expenseId, expenses.id),
        sql`${expenseItems.taxRate}::numeric <> 0`,
      ),
    );
  const foreignSupplier = qb
    .select({ one: sql`1` })
    .from(contacts)
    .where(
      and(
        eq(contacts.id, expenses.contactId),
        eq(contacts.orgId, orgId),
        sql`nullif(lower(${contacts.countryCode}), '') <> (select nullif(lower(${organisations.countryCode}), '') from ${organisations} where ${organisations.id} = ${orgId})`,
      ),
    );
  return and(
    options.includeConfirmed ? sql`true` : notExists(confirmedNoVat),
    sql`exists (${hasItem})`,
    notExists(hasTax),
    notExists(foreignSupplier),
    notExists(vatStatedBySource(qb, orgId, expenses.id)),
  ) as SQL;
}
