import { and, eq, inArray } from "drizzle-orm";
import { expenses, inboundDocuments } from "@opentab/db/schema";
import { db } from "@/lib/db";
import type { Target } from "./reconcile-types";

/** What a person needs to recognise a document a decision points at. */
export interface TargetLabel {
  type: "expense" | "source";
  id: string;
  number: string | null;
  day: string | null;
  amount: string | null;
  currency: string | null;
  party: string | null;
}

/**
 * The labels of the expenses and waiting records among `targets`, in their
 * order. Every query is scoped to `orgId`, so an id of another organisation,
 * and a target that is gone, give no entry. Other target types are ignored.
 */
export async function labelTargets(
  orgId: string,
  targets: Target[],
): Promise<TargetLabel[]> {
  const idsOf = (type: string) =>
    targets.flatMap((t) => (t.type === type && "id" in t ? [t.id] : []));
  const expenseIds = idsOf("expense");
  const sourceIds = idsOf("source");
  if (expenseIds.length === 0 && sourceIds.length === 0) return [];

  const expenseRows = expenseIds.length
    ? await db
        .select()
        .from(expenses)
        .where(and(eq(expenses.orgId, orgId), inArray(expenses.id, expenseIds)))
    : [];
  const sourceRows = sourceIds.length
    ? await db
        .select()
        .from(inboundDocuments)
        .where(
          and(
            eq(inboundDocuments.orgId, orgId),
            inArray(inboundDocuments.id, sourceIds),
          ),
        )
    : [];

  const labels = new Map<string, TargetLabel>();
  for (const e of expenseRows) {
    labels.set(`expense:${e.id}`, {
      type: "expense",
      id: e.id,
      number: e.supplierInvoiceNumber || e.expenseNumber,
      day: e.expenseDate,
      amount: e.total,
      currency: e.currencyCode,
      party: e.contactName,
    });
  }
  for (const r of sourceRows) {
    labels.set(`source:${r.id}`, {
      type: "source",
      id: r.id,
      number: r.documentNumber,
      day: r.issueDate,
      amount: r.amount,
      currency: r.currency,
      party: r.counterpartyName,
    });
  }
  return targets.flatMap((t) => {
    const label = "id" in t ? labels.get(`${t.type}:${t.id}`) : undefined;
    return label ? [label] : [];
  });
}
