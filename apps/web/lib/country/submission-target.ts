import { eq, type SQL } from "drizzle-orm";
import { lockExistingDocuments } from "@/lib/books";
import type { Db } from "@opentab/db";
import { countryIntegrationSubmissions as submissions } from "@opentab/db/schema";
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
 * Locks the row, which a cancel waits for: after true, no cancel can land
 * before the attempt row is written.
 */
export async function lockSendable(
  db: Db,
  orgId: string,
  target: SubmissionTarget,
): Promise<boolean> {
  const [row] = await lockExistingDocuments(db, orgId, [target.documentId]);
  return (
    row !== undefined &&
    row.status === "issued" &&
    row.issuer === "opentab" &&
    row.deletedAt === null
  );
}
