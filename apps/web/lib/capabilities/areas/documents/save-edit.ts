import type { Db } from "@opentab/db";
import { closeStaleDoubts } from "@/lib/inbox";
import {
  updateBill,
  updateDocument,
  type Kind,
  type PaymentChange,
} from "@/lib/books";

/**
 * Writes an edit: a bill with its payment, another kind with its credit links.
 * Returns what the edit did to an automatic payment, for the history.
 */
export async function saveEdit(
  db: Db,
  kind: Kind,
  edit: Parameters<typeof updateDocument>[1],
  extra: {
    paidOn?: string | null;
    credits?: { documentId: string; amount?: string | null }[];
  },
): Promise<PaymentChange | undefined> {
  if (kind !== "bill") {
    await updateDocument(db, {
      ...edit,
      credits: extra.credits?.map((c) => ({
        toDocumentId: c.documentId,
        amount: c.amount,
      })),
    });
    return undefined;
  }
  let followed: PaymentChange | undefined;
  await updateBill(db, {
    ...edit,
    paidOn: extra.paidOn,
    paymentFollowed: (change) => (followed = change),
  });
  // The edit may have undone the payment a doubt asks about.
  await closeStaleDoubts(db, edit.orgId);
  return followed;
}
