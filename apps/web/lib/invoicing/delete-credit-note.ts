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
 * Deletes a draft credit note and its activities in one transaction. Locks it
 * and checks status under the lock; false means issued or removed. Marks a
 * linked stored source row ignored so it is not left matched to a deleted note.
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
