import { and, eq } from "drizzle-orm";
import { documentAttachments, documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  DocumentNotFoundError,
  InvalidContentError,
  translateDbError,
} from "./errors";
import { assertPeriodOpen } from "./period";
import { lockDocument } from "./state";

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

/**
 * Removes a file from a document, under its lock and in an open period. The
 * original or fetched source file of a document that is no longer a draft stays.
 */
export async function detachFile(
  db: Db,
  input: { orgId: string; documentId: string; fileId: string },
): Promise<void> {
  const doc = await lockDocument(db, input.orgId, input.documentId);
  await assertPeriodOpen(db, input.orgId, [doc.issueDate]);
  const where = and(
    eq(documentAttachments.orgId, input.orgId),
    eq(documentAttachments.documentId, input.documentId),
    eq(documentAttachments.fileId, input.fileId),
  );
  const [attachment] = await db
    .select({ provenance: documentAttachments.provenance })
    .from(documentAttachments)
    .where(where);
  if (
    attachment &&
    attachment.provenance !== "manual" &&
    doc.status !== "draft"
  ) {
    throw new InvalidContentError(
      "source_file_locked",
      "The source file of an issued document cannot be removed",
    );
  }
  await db.delete(documentAttachments).where(where);
}
