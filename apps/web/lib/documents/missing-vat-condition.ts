import { and, eq, notExists, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  contacts,
  documentFlags,
  expenseItems,
  expenses,
  organisations,
  DOCUMENT_FLAG_KIND,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { vatStatedBySource } from "./vat-stated";

/**
 * The one missing-VAT rule, as a condition on `expenses`: the expense has
 * items, every item is at a zero rate, the supplier is domestic (equal country
 * codes, compared lowercased; an unknown country counts as domestic), nobody confirmed
 * "no VAT", and no linked myDATA record states VAT 0 (`vatStatedBySource`).
 * The to-do list, the Expenses tab with its count and "confirm no VAT" all use
 * it, so they cannot disagree. Combine it with the org scope yourself.
 */
export function missingVatCondition(
  orgId: string,
  /** Also match an expense already confirmed, so a second confirm stays idempotent. */
  options: { includeConfirmed?: boolean } = {},
): SQL {
  const confirmedNoVat = db
    .select({ one: sql`1` })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.expenseId, expenses.id),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
      ),
    );
  const hasItem = db
    .select({ one: sql`1` })
    .from(expenseItems)
    .where(eq(expenseItems.expenseId, expenses.id));
  const hasTax = db
    .select({ one: sql`1` })
    .from(expenseItems)
    .where(
      and(
        eq(expenseItems.expenseId, expenses.id),
        sql`${expenseItems.taxRate}::numeric <> 0`,
      ),
    );
  const foreignSupplier = db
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
    notExists(vatStatedBySource(db, orgId, expenses.id)),
  ) as SQL;
}
