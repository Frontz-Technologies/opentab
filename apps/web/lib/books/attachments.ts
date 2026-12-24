import { and, eq } from "drizzle-orm";
import { documentAttachments, documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { DocumentNotFoundError, translateDbError } from "./errors";

async function assertDocument(db: Db, orgId: string, id: string) {
  const [row] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.id, id)));
  if (!row) throw new DocumentNotFoundError();
}

/**
 * Attaches a stored file to a document. Not guarded by closed periods: a
 * receipt can be added to a booked record at any time. Attaching twice is one.
 */
export async function attachFile(
  db: Db,
  input: {
    orgId: string;
    documentId: string;
    fileId: string;
    provenance: "manual" | "original" | "fetched";
  },
): Promise<void> {
  await assertDocument(db, input.orgId, input.documentId);
  await translateDbError(() =>
    db.insert(documentAttachments).values(input).onConflictDoNothing(),
  );
}

export async function detachFile(
  db: Db,
  input: { orgId: string; documentId: string; fileId: string },
): Promise<void> {
  await assertDocument(db, input.orgId, input.documentId);
  await db
    .delete(documentAttachments)
    .where(
      and(
        eq(documentAttachments.orgId, input.orgId),
        eq(documentAttachments.documentId, input.documentId),
        eq(documentAttachments.fileId, input.fileId),
      ),
    );
}
