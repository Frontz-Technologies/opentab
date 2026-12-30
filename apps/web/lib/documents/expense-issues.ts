import { eq, isNull, notExists, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { documents, expenseAttachments, expenses } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";
import { bookedPurchases, documentIssueConditions } from "./document-issues";
import { missingVatCondition } from "./missing-vat-condition";

export type ExpenseIssueKind = "receipt" | "category" | "vat";
export type ExpenseIssueFilter = ExpenseIssueKind | "any";

/**
 * One SQL condition per fix, mirroring the rules in exceptions.ts. Built as
 * subqueries so a list never needs an array of ids.
 */
function issueConditions(orgId: string): Record<ExpenseIssueKind, SQL> {
  const hasAttachment = sharedDb
    .select({ one: sql`1` })
    .from(expenseAttachments)
    .where(eq(expenseAttachments.expenseId, expenses.id));
  return {
    receipt: notExists(hasAttachment),
    category: isNull(expenses.categoryId),
    vat: missingVatCondition(orgId),
  };
}

/** The condition for one filter. Combine it with the org scope yourself. */
export function expenseIssueCondition(
  orgId: string,
  filter: ExpenseIssueFilter,
): SQL {
  const c = issueConditions(orgId);
  return filter === "any"
    ? (or(c.receipt, c.category, c.vat) as SQL)
    : c[filter];
}

const counts = (cond: Record<ExpenseIssueKind, SQL>) => ({
  receipt: sql<number>`count(*) filter (where ${cond.receipt})`.mapWith(Number),
  category: sql<number>`count(*) filter (where ${cond.category})`.mapWith(
    Number,
  ),
  vat: sql<number>`count(*) filter (where ${cond.vat})`.mapWith(Number),
  any: sql<number>`count(*) filter (where ${or(cond.receipt, cond.category, cond.vat)})`.mapWith(
    Number,
  ),
});

/** How many bills and supplier credits need each fix, and how many need any. */
export async function countExpenseIssues(
  orgId: string,
  db: Db = sharedDb,
): Promise<Record<ExpenseIssueFilter, number>> {
  const [counted] = await db
    .select(counts(documentIssueConditions(orgId)))
    .from(documents)
    .where(bookedPurchases(orgId));
  return counted;
}
