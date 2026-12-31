import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { documentAttachments, documents, files } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  FileGoneError,
  FileInUseError,
  InvalidContentError,
  translateDbError,
} from "./errors";
import { isRecordStatus } from "./kinds";
import { assertPeriodOpen } from "./period";
import { lockDocument } from "./state";

/**
 * Refuses a file that another document of the organisation still stands on: one
 * receipt is one record. Locks the file, so two writers cannot both pass.
 */
export async function assertFileFree(
  db: Db,
  input: { orgId: string; documentId: string; fileId: string },
): Promise<void> {
  const { orgId, documentId, fileId } = input;
  const [file] = await db
    .select({ id: files.id, storedAt: files.storedAt })
    .from(files)
    .where(and(eq(files.orgId, orgId), eq(files.id, fileId)))
    .for("update");
  if (!file?.storedAt) throw new FileGoneError();
  await assertNoHolder(db, orgId, fileId, documentId);
}

/**
 * Refuses a file that a standing document other than `except` holds. Asks
 * nothing about the file itself: for bytes that are still to be stored.
 */
export async function assertNoHolder(
  db: Db,
  orgId: string,
  fileId: string,
  except?: string,
): Promise<void> {
  const [other] = await db
    .select({ id: documents.id })
    .from(documentAttachments)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, documentAttachments.orgId),
        eq(documents.id, documentAttachments.documentId),
      ),
    )
    .where(
      and(
        eq(documentAttachments.orgId, orgId),
        eq(documentAttachments.fileId, fileId),
        except ? ne(documents.id, except) : undefined,
        ne(documents.status, "void"),
        isNull(documents.deletedAt),
      ),
    )
    .limit(1);
  if (other) throw new FileInUseError(other.id);
}

/**
 * Attaches a stored file to a document, under its lock. Not guarded by closed
 * periods: a receipt can be added to a booked record at any time. Attaching
 * twice is one; a file first attached by hand and later received as the
 * original or fetched source becomes that source, and never goes back.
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
  await lockDocument(db, input.orgId, input.documentId);
  const [file] = await db
    .select({ storedAt: files.storedAt })
    .from(files)
    .where(and(eq(files.orgId, input.orgId), eq(files.id, input.fileId)))
    .for("key share");
  if (!file?.storedAt) throw new FileGoneError();
  await translateDbError(() =>
    db
      .insert(documentAttachments)
      .values(input)
      .onConflictDoUpdate({
        target: [documentAttachments.documentId, documentAttachments.fileId],
        set: {
          provenance: sql`case when ${documentAttachments.provenance} = 'manual' then excluded.provenance else ${documentAttachments.provenance} end`,
        },
      }),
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
  if (isRecordStatus(doc.status)) {
    await assertPeriodOpen(db, input.orgId, [doc.issueDate]);
  }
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
  await db
    .update(files)
    .set({ lastUsedAt: sql`now()` })
    .where(and(eq(files.orgId, input.orgId), eq(files.id, input.fileId)));
}
