import { and, eq, inArray } from "drizzle-orm";
import { documents, inboxItems } from "@opentab/db/schema";
import { PURCHASE_KINDS } from "@/lib/books";
import { signedBillTotal } from "./bill-total";
import type { Db } from "@opentab/db";
import type { Target } from "./reconcile-types";

/** What a person needs to recognise a document a decision points at. */
export interface TargetLabel {
  type: "purchase" | "source";
  id: string;
  number: string | null;
  day: string | null;
  amount: string | null;
  currency: string | null;
  party: string | null;
}

/**
 * Labels of the expenses and waiting records among `targets`, in order; scoped
 * to `orgId`. An expense target is a bill or supplier credit; a supplier credit
 * shows a negative amount.
 * Foreign, gone and other targets give no entry.
 */
export async function labelTargets(
  orgId: string,
  targets: Target[],
  db: Db,
): Promise<TargetLabel[]> {
  const idsOf = (type: string) =>
    targets.flatMap((t) => (t.type === type ? [t.id] : []));
  const purchaseIds = idsOf("purchase");
  const sourceIds = idsOf("source");
  if (purchaseIds.length === 0 && sourceIds.length === 0) return [];

  const documentRows = purchaseIds.length
    ? await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.orgId, orgId),
            inArray(documents.id, purchaseIds),
            inArray(documents.kind, [...PURCHASE_KINDS]),
          ),
        )
    : [];
  const sourceRows = sourceIds.length
    ? await db
        .select()
        .from(inboxItems)
        .where(
          and(eq(inboxItems.orgId, orgId), inArray(inboxItems.id, sourceIds)),
        )
    : [];

  const labels = new Map<string, TargetLabel>();
  for (const d of documentRows) {
    labels.set(`purchase:${d.id}`, {
      type: "purchase",
      id: d.id,
      number: d.number,
      day: d.issueDate,
      amount: signedBillTotal(d),
      currency: d.currencyCode,
      party: d.counterpartyName,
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
    const label = labels.get(`${t.type}:${t.id}`);
    return label ? [label] : [];
  });
}
