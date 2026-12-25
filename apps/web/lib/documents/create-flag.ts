import { and, eq } from "drizzle-orm";
import {
  creditNotes,
  documentFlags,
  documents,
  expenses,
  invoices,
  DOCUMENT_FLAG_KIND,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { signedBillTotal } from "./bill-total";
import { raiseAmountMismatch } from "./flags";
import { openFlagId } from "./open-flag";
import type { MatchTarget } from "./match";
import type { Difference, ReviewReason, Target } from "./reconcile-types";

export type FlagCandidate = {
  type: "expense" | "invoice" | "credit_note";
  id: string;
  /** A bill in `document`: the id is a document id. */
  document?: true;
  differences: Difference[];
};

/** The documents of a `several` review, each with what differs on it. */
export function candidatesOf(decision: {
  each?: { target: Target; differences: Difference[] }[];
}): FlagCandidate[] {
  return (decision.each ?? []).flatMap(({ target, differences }) =>
    target.type === "expense" ||
    target.type === "invoice" ||
    target.type === "credit_note"
      ? [
          {
            type: target.type,
            id: target.id,
            ...("document" in target && { document: true as const }),
            differences,
          },
        ]
      : [],
  );
}

/** How many candidates a flag keeps: the card prints a few and counts the rest. */
const MAX_CANDIDATES = 50;

/**
 * Raises a flag against a source row; returns the existing flag's id when an
 * open or handled flag of the same kind already exists. Null target stores no
 * expense, invoice or credit note. amount_mismatch also closes closeFlagId in
 * the same transaction.
 */
export async function createFlag(
  db: Db,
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
    reason?: ReviewReason;
    /** `several` only: what differs on each document that fits, at most `MAX_CANDIDATES`. */
    candidates?: FlagCandidate[];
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
  const [canonical] = target ? await canonicalOf(db, orgId, target) : [];
  if (kind === DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH) {
    if (
      !target ||
      target.type === "credit_note" ||
      ("document" in target && target.type !== "expense")
    ) {
      throw new Error("An amount mismatch names an expense or an invoice");
    }
    const isInvoice = target.type === "invoice";
    const onBill = "document" in target;
    const raised = await db.transaction((tx) =>
      raiseAmountMismatch(tx, orgId, {
        expenseId: isInvoice || onBill ? null : target.id,
        invoiceId: isInvoice ? target.id : null,
        documentId: onBill ? target.id : null,
        inboundDocumentId: doc.id,
        documentAmount: doc.amount,
        canonicalAmount: canonical?.total ?? null,
        documentVat: doc.bookedVat ?? null,
        canonicalVat: canonical?.taxAmount ?? null,
        differences: doc.differences,
        reason: doc.reason ?? "values_differ",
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
      ...targetColumns(target),
      inboundDocumentId: doc.id,
      detailJson: {
        documentAmount: doc.amount,
        canonicalAmount: canonical?.total ?? null,
        documentVat: doc.bookedVat ?? null,
        canonicalVat: canonical?.taxAmount ?? null,
        ...(doc.differences && { differences: doc.differences }),
        ...(doc.reason && { reason: doc.reason }),
        ...(doc.candidates?.length && {
          candidateCount: doc.candidates.length,
          candidates: doc.candidates.slice(0, MAX_CANDIDATES),
        }),
      },
    })
    .onConflictDoNothing()
    .returning({ id: documentFlags.id });
  return flag?.id ?? openFlagId(db, orgId, doc.id, kind);
}

/** The flag column a target is stored in. */
function targetColumns(target: MatchTarget | null) {
  if (target && "document" in target) return { documentId: target.id };
  if (target?.type === "invoice") return { invoiceId: target.id };
  if (target?.type === "credit_note") return { creditNoteId: target.id };
  if (target?.type === "expense") return { expenseId: target.id };
  return {};
}

/** The target's own total and VAT, read by id within the org. */
async function canonicalOf(
  db: Db,
  orgId: string,
  target: MatchTarget,
): Promise<{ total: string; taxAmount: string }[]> {
  if ("document" in target) {
    const [found] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.id, target.id), eq(documents.orgId, orgId)));
    if (!found) return [];
    // A sale card shows the total with VAT; a purchase card its signed gross.
    if (target.type !== "expense") {
      return [{ total: found.taxInclusiveTotal, taxAmount: found.vatTotal }];
    }
    const credit =
      found.kind === "supplier_credit" && found.vatTotal !== "0.00";
    return [
      {
        total: signedBillTotal(found),
        taxAmount: credit ? `-${found.vatTotal}` : found.vatTotal,
      },
    ];
  }
  return oldCanonicalOf(db, orgId, target);
}

function oldCanonicalOf(db: Db, orgId: string, target: MatchTarget) {
  if (target.type === "invoice") {
    return db
      .select({ total: invoices.total, taxAmount: invoices.taxAmount })
      .from(invoices)
      .where(and(eq(invoices.id, target.id), eq(invoices.orgId, orgId)));
  }
  if (target.type === "credit_note") {
    return db
      .select({ total: creditNotes.total, taxAmount: creditNotes.taxAmount })
      .from(creditNotes)
      .where(and(eq(creditNotes.id, target.id), eq(creditNotes.orgId, orgId)));
  }
  return db
    .select({ total: expenses.total, taxAmount: expenses.taxAmount })
    .from(expenses)
    .where(and(eq(expenses.id, target.id), eq(expenses.orgId, orgId)));
}
