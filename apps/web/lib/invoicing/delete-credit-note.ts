import { and, eq } from "drizzle-orm";
import { activities, creditNotes, ENTITY_TYPE } from "@/lib/entities";
import { db } from "@/lib/db";
import { markSourceRecordsDeleted } from "@/lib/documents";

/**
 * Deletes a credit note of the org with its activities, in one transaction.
 * The credit note is locked first, then a stored source row linked to it is
 * marked ignored, so it is not left matched with no target: the order of the
 * link (document, then row).
 */
export async function deleteCreditNoteRow(
  orgId: string,
  id: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .select({ id: creditNotes.id })
      .from(creditNotes)
      .where(and(eq(creditNotes.id, id), eq(creditNotes.orgId, orgId)))
      .for("update");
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
  });
}
