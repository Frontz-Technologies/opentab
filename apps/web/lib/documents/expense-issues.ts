import { and, eq, inArray, isNull, notExists, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { expenseAttachments, expenses } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { missingVatCondition } from "./missing-vat-condition";

export type ExpenseIssueKind = "receipt" | "category" | "vat";
export type ExpenseIssueFilter = ExpenseIssueKind | "any";

const ISSUE_KINDS: ExpenseIssueKind[] = ["receipt", "category", "vat"];

/**
 * One SQL condition per fix, matching the to-do list rules in `exceptions.ts`
 * (no file, no category, missing VAT per `missingVatCondition`). Built as
 * subqueries so a list never needs an array of ids.
 */
function issueConditions(orgId: string): Record<ExpenseIssueKind, SQL> {
  const hasAttachment = db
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

/** How many expenses need each fix, and how many need any: one query. */
export async function countExpenseIssues(
  orgId: string,
): Promise<Record<ExpenseIssueFilter, number>> {
  const c = issueConditions(orgId);
  const [row] = await db
    .select({
      receipt: sql<number>`count(*) filter (where ${c.receipt})`.mapWith(
        Number,
      ),
      category: sql<number>`count(*) filter (where ${c.category})`.mapWith(
        Number,
      ),
      vat: sql<number>`count(*) filter (where ${c.vat})`.mapWith(Number),
      any: sql<number>`count(*) filter (where ${or(c.receipt, c.category, c.vat)})`.mapWith(
        Number,
      ),
    })
    .from(expenses)
    .where(eq(expenses.orgId, orgId));
  return row;
}

/** Which fixes each of these expenses needs. Pass one page of ids. */
export async function listExpenseIssueKinds(
  orgId: string,
  expenseIds: string[],
): Promise<Record<string, ExpenseIssueKind[]>> {
  if (expenseIds.length === 0) return {};
  const c = issueConditions(orgId);
  const rows = await db
    .select({
      id: expenses.id,
      receipt: sql<boolean>`${c.receipt}`,
      category: sql<boolean>`${c.category}`,
      vat: sql<boolean>`${c.vat}`,
    })
    .from(expenses)
    .where(and(eq(expenses.orgId, orgId), inArray(expenses.id, expenseIds)));
  return Object.fromEntries(
    rows.map((r) => [r.id, ISSUE_KINDS.filter((k) => r[k])]),
  );
}
