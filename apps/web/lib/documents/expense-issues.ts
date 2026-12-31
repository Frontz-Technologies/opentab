import { or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";
import { bookedPurchases, documentIssueConditions } from "./document-issues";

export type ExpenseIssueKind = "receipt" | "category" | "vat";
export type ExpenseIssueFilter = ExpenseIssueKind | "any";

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
