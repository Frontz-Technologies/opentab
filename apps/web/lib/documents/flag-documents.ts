import { and, eq, inArray, isNotNull, or } from "drizzle-orm";
import { documentFlags, documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { Kind } from "@/lib/books";

type Slots = {
  expenseId?: string;
  relatedExpenseId?: string;
  invoiceId?: string;
  creditNoteId?: string;
};

/**
 * Card slots for flags that name a `document`: its id goes where the old id of
 * its kind would (a purchase kind as the expense, a related document as the
 * related expense). Flags without a document id are left out; nothing is read
 * while `kinds` is empty. Scoped to `orgId`.
 */
export async function flagDocumentSlots(
  db: Db,
  orgId: string,
  flagIds: string[],
  kinds: readonly Kind[],
): Promise<Map<string, Slots>> {
  const slots = new Map<string, Slots>();
  if (kinds.length === 0 || flagIds.length === 0) return slots;
  const rows = await db
    .select({
      id: documentFlags.id,
      documentId: documentFlags.documentId,
      relatedDocumentId: documentFlags.relatedDocumentId,
      kind: documents.kind,
    })
    .from(documentFlags)
    .leftJoin(
      documents,
      and(
        eq(documents.orgId, documentFlags.orgId),
        eq(documents.id, documentFlags.documentId),
      ),
    )
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        inArray(documentFlags.id, flagIds),
        or(
          isNotNull(documentFlags.documentId),
          isNotNull(documentFlags.relatedDocumentId),
        ),
      ),
    );
  for (const r of rows) {
    const s: Slots = {};
    if (r.relatedDocumentId) s.relatedExpenseId = r.relatedDocumentId;
    if (r.documentId && r.kind && kinds.includes(r.kind as Kind)) {
      if (r.kind === "invoice") s.invoiceId = r.documentId;
      else if (r.kind === "credit_note") s.creditNoteId = r.documentId;
      else s.expenseId = r.documentId;
    }
    slots.set(r.id, s);
  }
  return slots;
}
