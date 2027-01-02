import { and, eq, inArray, isNotNull, or } from "drizzle-orm";
import { documentFlags, documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { Kind } from "@/lib/books";

type Slots = {
  documentId?: string;
  documentKind?: Kind;
  relatedDocumentId?: string;
};

/**
 * The documents of the flags that name one, with its kind. Flags without a
 * document id are left out. Scoped to `orgId`.
 */
export async function flagDocumentSlots(
  db: Db,
  orgId: string,
  flagIds: string[],
): Promise<Map<string, Slots>> {
  const slots = new Map<string, Slots>();
  if (flagIds.length === 0) return slots;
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
    if (r.relatedDocumentId) s.relatedDocumentId = r.relatedDocumentId;
    if (r.documentId && r.kind) {
      s.documentId = r.documentId;
      s.documentKind = r.kind as Kind;
    }
    slots.set(r.id, s);
  }
  return slots;
}
