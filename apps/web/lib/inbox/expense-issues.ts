import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";
import type { NEED_KINDS } from "@/lib/entities";
import { bookedPurchases, documentIssueConditions } from "./document-issues";

export type ExpenseIssueKind = (typeof NEED_KINDS)[number];
export type ExpenseIssueFilter = ExpenseIssueKind | "any";

const counts = (cond: Record<ExpenseIssueFilter, SQL>) => ({
  receipt: sql<number>`count(*) filter (where ${cond.receipt})`.mapWith(Number),
  category: sql<number>`count(*) filter (where ${cond.category})`.mapWith(
    Number,
  ),
  vat: sql<number>`count(*) filter (where ${cond.vat})`.mapWith(Number),
  any: sql<number>`count(*) filter (where ${cond.any})`.mapWith(Number),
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
