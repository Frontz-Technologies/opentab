import { and, eq, inArray } from "drizzle-orm";
import { creditNotes, CREDIT_NOTE_STATUS } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  lockCreditNoteForTransition,
  type CreditCheckResult,
} from "./credit-cap";
import { assignCreditNoteNumberIfMissing } from "./credit-note-numbering";

/**
 * Publishes a draft or sends a draft or published credit note in one
 * transaction: the invoice and credit note rows are locked and the cap is
 * checked on the fresh row first, and the status UPDATE only matches a row
 * still in a source status. Returns the refusal, or null when it is done.
 */
export async function transitionCreditNote(
  db: Db,
  input: {
    orgId: string;
    id: string;
    invoiceId: string | null;
    to: "published" | "sent";
  },
): Promise<Extract<CreditCheckResult, { ok: false }> | null> {
  const { orgId, id, invoiceId, to } = input;
  const from: number[] =
    to === "published"
      ? [CREDIT_NOTE_STATUS.DRAFT]
      : [CREDIT_NOTE_STATUS.DRAFT, CREDIT_NOTE_STATUS.PUBLISHED];
  return db.transaction(async (tx) => {
    const check = await lockCreditNoteForTransition(tx, {
      orgId,
      creditNoteId: id,
      invoiceId,
      fromStatuses: from,
    });
    if (!check.ok) return check;
    const now = new Date();
    await tx
      .update(creditNotes)
      .set(
        to === "published"
          ? { status: CREDIT_NOTE_STATUS.PUBLISHED, updatedAt: now }
          : { status: CREDIT_NOTE_STATUS.SENT, sentAt: now, updatedAt: now },
      )
      .where(
        and(
          eq(creditNotes.id, id),
          eq(creditNotes.orgId, orgId),
          inArray(creditNotes.status, from),
        ),
      );
    await assignCreditNoteNumberIfMissing(id, orgId, tx);
    return null;
  });
}
