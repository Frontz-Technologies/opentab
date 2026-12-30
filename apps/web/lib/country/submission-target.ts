import { and, eq, type SQL } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  countryIntegrationSubmissions as submissions,
  documents,
} from "@opentab/db/schema";
import { ENTITY_TYPE } from "@/lib/entities";

/** The document a send, a cancel or a failed check belongs to. */
export type SubmissionTarget = { documentId: string };

/** The row filter of the target's attempts (the organisation is added by the caller). */
export function targetWhere(target: SubmissionTarget): SQL {
  return eq(submissions.documentId, target.documentId);
}

/** The id columns of a new attempt row. */
export function targetColumns(target: SubmissionTarget) {
  return { documentId: target.documentId };
}

/** The entity an activity entry about this target is written on. */
export function targetEntity(target: SubmissionTarget) {
  return { entityType: ENTITY_TYPE.DOCUMENT, entityId: target.documentId };
}

/**
 * Locks the document row and says whether it can still be sent. A cancel waits
 * for the lock, so after this returns true inside a transaction no cancel can
 * land before the attempt row is written. A document is sendable while issued
 * by OpenTab and not deleted.
 */
export async function lockSendable(
  db: Db,
  orgId: string,
  target: SubmissionTarget,
): Promise<boolean> {
  const [row] = await db
    .select({
      status: documents.status,
      issuer: documents.issuer,
      deletedAt: documents.deletedAt,
    })
    .from(documents)
    .where(and(eq(documents.id, target.documentId), eq(documents.orgId, orgId)))
    .for("update");
  return (
    row !== undefined &&
    row.status === "issued" &&
    row.issuer === "opentab" &&
    row.deletedAt === null
  );
}
