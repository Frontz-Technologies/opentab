import { and, eq, inArray, isNull, notExists, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { documents, expenseAttachments, expenses } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";
import type { Kind } from "../books/kinds";
import { bookedPurchases, documentIssueConditions } from "./document-issues";
import { DOCUMENT_READ_KINDS } from "./read-kinds";
import { missingVatCondition } from "./missing-vat-condition";

export type ExpenseIssueKind = "receipt" | "category" | "vat";
export type ExpenseIssueFilter = ExpenseIssueKind | "any";

const ISSUE_KINDS: ExpenseIssueKind[] = ["receipt", "category", "vat"];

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

/** How many expenses need each fix, and how many need any: one query per table. */
export async function countExpenseIssues(
  orgId: string,
  db: Db = sharedDb,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<Record<ExpenseIssueFilter, number>> {
  const [base] = await db
    .select(counts(issueConditions(orgId)))
    .from(expenses)
    .where(eq(expenses.orgId, orgId));
  const scope = bookedPurchases(orgId, documentKinds);
  if (!scope) return base;
  const [more] = await db
    .select(counts(documentIssueConditions(orgId)))
    .from(documents)
    .where(scope);
  return {
    receipt: base.receipt + more.receipt,
    category: base.category + more.category,
    vat: base.vat + more.vat,
    any: base.any + more.any,
  };
}

/** Which fixes each of these expenses needs. Pass one page of ids. */
// Old expenses only: the expense list screens move to document in E2a.
export async function listExpenseIssueKinds(
  orgId: string,
  expenseIds: string[],
): Promise<Record<string, ExpenseIssueKind[]>> {
  if (expenseIds.length === 0) return {};
  const c = issueConditions(orgId);
  const rows = await sharedDb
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
