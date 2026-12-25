import { and, eq } from "drizzle-orm";
import { documentFlags, DOCUMENT_FLAG_KIND } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { openFlagId } from "./open-flag";

/**
 * Flags a source record for review, reusing any existing flag.
 * `candidate` (an expense, or a bill when `document` is set) goes on the flag
 * only; the record is never linked. Scoped to orgId.
 */
export async function raiseSourceReview(
  db: Db,
  orgId: string,
  doc: { id: string; amount: string | null },
  candidate: { id: string; document?: true } | null,
): Promise<string> {
  const [existing] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, doc.id),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.SOURCE_REVIEW),
      ),
    )
    .limit(1);
  if (existing) return existing.id;
  const [flag] = await db
    .insert(documentFlags)
    .values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.SOURCE_REVIEW,
      ...(candidate?.document
        ? { documentId: candidate.id }
        : { expenseId: candidate?.id ?? null }),
      inboundDocumentId: doc.id,
      detailJson: {
        documentAmount: doc.amount,
        canonicalAmount: null,
        documentVat: null,
        canonicalVat: null,
      },
    })
    .onConflictDoNothing()
    .returning({ id: documentFlags.id });
  return (
    flag?.id ?? openFlagId(db, orgId, doc.id, DOCUMENT_FLAG_KIND.SOURCE_REVIEW)
  );
}
