import { and, eq } from "drizzle-orm";
import {
  activities,
  CREDIT_NOTE_STATUS,
  creditNotes,
  ENTITY_TYPE,
} from "@/lib/entities";
import { db } from "@/lib/db";
import { markSourceRecordsDeleted } from "@/lib/documents";

/**
 * Deletes a draft credit note of the org with its activities, in one
 * transaction. The credit note is locked first and its status checked under
 * the lock (false: it was issued or removed meanwhile, nothing changes), then
 * a stored source row linked to it is marked ignored, so it is not left
 * matched with no target.
 */
export async function deleteCreditNoteRow(
  orgId: string,
  id: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ status: creditNotes.status })
      .from(creditNotes)
      .where(and(eq(creditNotes.id, id), eq(creditNotes.orgId, orgId)))
      .for("update");
    if (locked?.status !== CREDIT_NOTE_STATUS.DRAFT) return false;
    await markSourceRecordsDeleted(tx, orgId, { creditNoteId: id });
    await tx
      .delete(activities)
      .where(
        and(
          eq(activities.entityType, ENTITY_TYPE.CREDIT_NOTE),
          eq(activities.entityId, id),
        ),
      );
    await tx
      .delete(creditNotes)
      .where(and(eq(creditNotes.id, id), eq(creditNotes.orgId, orgId)));
    return true;
  });
}
