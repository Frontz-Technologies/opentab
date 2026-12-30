import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  documents,
  expenses,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { isBill } from "./bill-candidates";
import { missingVat } from "./document-issues";
import { isUuid } from "./ids";
import { lockBill } from "./link";
import { missingVatCondition } from "./missing-vat-condition";

export type ConfirmNoVatResult =
  { kind: "confirmed" } | { kind: "not_found" } | { kind: "unsupported" };

/**
 * Records that a zero-VAT expense is correct. Idempotent under parallel calls:
 * the expense row is locked while the flag is checked and added.
 */
export async function confirmNoVatWith(
  db: Db,
  orgId: string,
  expenseId: string,
): Promise<ConfirmNoVatResult> {
  if (!isUuid(expenseId)) return { kind: "not_found" };
  if (await isBill(db, orgId, expenseId)) {
    return confirmNoVatOnBill(db, orgId, expenseId);
  }
  return db.transaction(async (tx) => {
    const [expense] = await tx
      .select({ id: expenses.id })
      .from(expenses)
      .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)))
      .for("update");
    if (!expense) return { kind: "not_found" };

    const [missing] = await tx
      .select({ id: expenses.id })
      .from(expenses)
      .where(
        and(
          eq(expenses.id, expenseId),
          eq(expenses.orgId, orgId),
          missingVatCondition(orgId, { includeConfirmed: true }),
        ),
      );
    if (!missing) return { kind: "unsupported" };

    const [existing] = await tx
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
      await tx.insert(documentFlags).values({
        orgId,
        kind: DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED,
        expenseId,
        status: DOCUMENT_FLAG_STATUS.RESOLVED,
      });
    }
    return { kind: "confirmed" };
  });
}

async function confirmNoVatOnBill(
  db: Db,
  orgId: string,
  billId: string,
): Promise<ConfirmNoVatResult> {
  return db.transaction(async (tx) => {
    if (!(await lockBill(tx, orgId, billId))) return { kind: "not_found" };
    const [missing] = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.id, billId),
          eq(documents.orgId, orgId),
          missingVat(orgId, { includeConfirmed: true }),
        ),
      );
    if (!missing) return { kind: "unsupported" };
    const [existing] = await tx
      .select({ id: documentFlags.id })
      .from(documentFlags)
      .where(
        and(
          eq(documentFlags.orgId, orgId),
          eq(documentFlags.documentId, billId),
          eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
        ),
      );
    if (!existing) {
      await tx.insert(documentFlags).values({
        orgId,
        kind: DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED,
        documentId: billId,
        status: DOCUMENT_FLAG_STATUS.RESOLVED,
      });
    }
    return { kind: "confirmed" };
  });
}
