import { and, eq, sql } from "drizzle-orm";
import {
  documentFlags,
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { linkDocumentToExpense } from "./link";

export type FlagAction = "use_source" | "keep" | "dismiss";

export type ResolveFlagResult =
  | { kind: "resolved" }
  | { kind: "dismissed" }
  | { kind: "not_found" }
  | { kind: "unsupported" };

/**
 * Settles one open flag. `use_source` copies the source total onto the
 * expense (subtotal is recomputed from the tax amount) and links the source
 * row when it is not linked yet, with method `manual`. `keep` leaves the
 * expense untouched and resolves. `dismiss` closes the flag without a
 * decision. Reads and writes are scoped to `orgId`.
 */
export async function resolveFlag(
  orgId: string,
  flagId: string,
  action: FlagAction,
): Promise<ResolveFlagResult> {
  const [flag] = await db
    .select()
    .from(documentFlags)
    .where(and(eq(documentFlags.id, flagId), eq(documentFlags.orgId, orgId)));
  if (!flag || flag.status !== DOCUMENT_FLAG_STATUS.OPEN) {
    return { kind: "not_found" };
  }

  const status =
    action === "dismiss"
      ? DOCUMENT_FLAG_STATUS.DISMISSED
      : DOCUMENT_FLAG_STATUS.RESOLVED;

  if (action === "use_source") {
    if (!flag.expenseId || !flag.inboundDocumentId) {
      return { kind: "unsupported" };
    }
    const expenseId = flag.expenseId;
    const [doc] = await db
      .select()
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.id, flag.inboundDocumentId),
          eq(inboundDocuments.orgId, orgId),
        ),
      );
    if (!doc?.amount) return { kind: "unsupported" };
    const amount = doc.amount;

    await db.transaction(async (tx) => {
      await tx
        .update(expenses)
        .set({
          total: amount,
          subtotal: sql`${amount}::numeric - ${expenses.taxAmount}`,
          updatedAt: new Date(),
        })
        .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
      if (!doc.matchedExpenseId) {
        await linkDocumentToExpense(
          tx,
          orgId,
          doc,
          expenseId,
          INBOUND_DOCUMENT_LINK_METHOD.MANUAL,
        );
      }
      await tx
        .update(documentFlags)
        .set({ status, updatedAt: new Date() })
        .where(
          and(eq(documentFlags.id, flagId), eq(documentFlags.orgId, orgId)),
        );
    });
    return { kind: "resolved" };
  }

  await db
    .update(documentFlags)
    .set({ status, updatedAt: new Date() })
    .where(and(eq(documentFlags.id, flagId), eq(documentFlags.orgId, orgId)));
  return { kind: action === "dismiss" ? "dismissed" : "resolved" };
}

/**
 * Records that a zero-VAT expense is correct, so it never shows up as
 * `expense_missing_vat` again. Idempotent. Returns false when the expense is
 * not in the org.
 */
export async function confirmNoVat(
  orgId: string,
  expenseId: string,
): Promise<boolean> {
  const [expense] = await db
    .select({ id: expenses.id })
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  if (!expense) return false;

  const [existing] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.expenseId, expenseId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
      ),
    );
  if (!existing) {
    await db.insert(documentFlags).values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED,
      expenseId,
      status: DOCUMENT_FLAG_STATUS.RESOLVED,
    });
  }
  return true;
}
