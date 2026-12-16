import { and, eq, ne } from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";

/**
 * Raises the flag of a source record that needs a person (its stored
 * `reviewReason`). One flag per record, open or already handled: the existing
 * flag's id is returned instead. `candidateExpenseId` is an expense of the
 * user's that looks like the record; it only goes on the flag, the record is
 * never linked to it. The reason itself stays on the row. Scoped to `orgId`.
 */
export async function raiseSourceReview(
  orgId: string,
  doc: { id: string; amount: string | null },
  candidateExpenseId: string | null,
): Promise<string> {
  const [existing] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, doc.id),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.SOURCE_REVIEW),
        // A card closed as stale (resolved on a row that is still unlinked) does not count.
        ne(documentFlags.status, DOCUMENT_FLAG_STATUS.RESOLVED),
      ),
    )
    .limit(1);
  if (existing) return existing.id;
  const [flag] = await db
    .insert(documentFlags)
    .values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.SOURCE_REVIEW,
      expenseId: candidateExpenseId,
      inboundDocumentId: doc.id,
      detailJson: {
        documentAmount: doc.amount,
        canonicalAmount: null,
        documentVat: null,
        canonicalVat: null,
      },
    })
    .returning({ id: documentFlags.id });
  return flag.id;
}
