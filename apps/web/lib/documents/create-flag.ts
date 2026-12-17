import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  expenses,
  invoices,
  DOCUMENT_FLAG_KIND,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { raiseAmountMismatch } from "./flags";
import type { MatchTarget } from "./match";
import type { Difference } from "./reconcile-types";

/**
 * Raises a flag against a source row. A flag of the same kind for the same
 * source row is never raised twice, open or already handled: the existing
 * flag's id is returned instead. A null `target` (a credit note, which has
 * no flag column of its own) stores no invoice or expense. An `amount_mismatch` goes through
 * `raiseAmountMismatch`, which also closes `closeFlagId` (the flag it
 * supersedes) in the same transaction.
 */
export async function createFlag(
  orgId: string,
  kind: string,
  target: MatchTarget | null,
  doc: {
    id: string;
    amount: string;
    bookedVat?: string | null;
    /** What differs, from a review decision; stored in the flag's detail. */
    differences?: Difference[];
    /** Why the decision was a review; stored in the flag's detail. */
    reason?: string;
  },
  closeFlagId?: string,
) {
  const [existing] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, doc.id),
        eq(documentFlags.kind, kind),
      ),
    )
    .limit(1);
  if (existing && kind !== DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH) {
    return existing.id;
  }
  const isInvoice = target?.type === "invoice";
  const [canonical] = !target
    ? []
    : isInvoice
      ? await db
          .select({ total: invoices.total, taxAmount: invoices.taxAmount })
          .from(invoices)
          .where(and(eq(invoices.id, target.id), eq(invoices.orgId, orgId)))
      : await db
          .select({ total: expenses.total, taxAmount: expenses.taxAmount })
          .from(expenses)
          .where(and(eq(expenses.id, target.id), eq(expenses.orgId, orgId)));
  if (kind === DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH) {
    if (!target) throw new Error("An amount mismatch names its target");
    const raised = await db.transaction((tx) =>
      raiseAmountMismatch(tx, orgId, {
        expenseId: isInvoice ? null : target.id,
        invoiceId: isInvoice ? target.id : null,
        inboundDocumentId: doc.id,
        documentAmount: doc.amount,
        canonicalAmount: canonical?.total ?? null,
        documentVat: doc.bookedVat ?? null,
        canonicalVat: canonical?.taxAmount ?? null,
        differences: doc.differences,
        closeFlagId,
      }),
    );
    return raised.id;
  }
  const [flag] = await db
    .insert(documentFlags)
    .values({
      orgId,
      kind,
      ...(target &&
        (isInvoice ? { invoiceId: target.id } : { expenseId: target.id })),
      inboundDocumentId: doc.id,
      detailJson: {
        documentAmount: doc.amount,
        canonicalAmount: canonical?.total ?? null,
        documentVat: doc.bookedVat ?? null,
        canonicalVat: canonical?.taxAmount ?? null,
        ...(doc.differences && { differences: doc.differences }),
        ...(doc.reason && { reason: doc.reason }),
      },
    })
    .returning({ id: documentFlags.id });
  return flag.id;
}
