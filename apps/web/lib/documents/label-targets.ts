import { and, eq, inArray } from "drizzle-orm";
import { documents, expenses, inboundDocuments } from "@opentab/db/schema";
import { PURCHASE_KINDS, SIGN, type Kind } from "@/lib/books";
import { db } from "@/lib/db";
import { DOCUMENT_READ_KINDS } from "./read-kinds";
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
 * Labels of the expenses and waiting records among `targets`, in order; scoped
 * to `orgId`. An expense target may be a bill or supplier credit in `document`
 * (for kinds in `documentKinds`); a supplier credit shows a negative amount.
 * Foreign, gone and other targets give no entry.
 */
export async function labelTargets(
  orgId: string,
  targets: Target[],
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
  reader: Pick<typeof db, "select"> = db,
): Promise<TargetLabel[]> {
  const idsOf = (type: string) =>
    targets.flatMap((t) => (t.type === type && "id" in t ? [t.id] : []));
  const expenseIds = idsOf("expense");
  const sourceIds = idsOf("source");
  if (expenseIds.length === 0 && sourceIds.length === 0) return [];

  const purchaseKinds = documentKinds.filter((k) => PURCHASE_KINDS.includes(k));
  const documentRows =
    expenseIds.length && purchaseKinds.length
      ? await reader
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.orgId, orgId),
              inArray(documents.id, expenseIds),
              inArray(documents.kind, purchaseKinds),
            ),
          )
      : [];
  const expenseRows = expenseIds.length
    ? await reader
        .select()
        .from(expenses)
        .where(and(eq(expenses.orgId, orgId), inArray(expenses.id, expenseIds)))
    : [];
  const sourceRows = sourceIds.length
    ? await reader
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
  for (const d of documentRows) {
    labels.set(`expense:${d.id}`, {
      type: "expense",
      id: d.id,
      number: d.number,
      day: d.issueDate,
      amount: SIGN[d.kind as Kind] < 0 ? `-${d.payableTotal}` : d.payableTotal,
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
    const label = "id" in t ? labels.get(`${t.type}:${t.id}`) : undefined;
    return label ? [label] : [];
  });
}
