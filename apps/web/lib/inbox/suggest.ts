import { and, eq, or } from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db } from "@/lib/db";
import { signedBillTotal } from "./bill-total";
import { closeFlag } from "./close-flag";
import type { ResolveFlagResult } from "./flags";
import { lockBill, type Tx } from "./link";

/**
 * Raises the duplicate card for a draft just booked, in its transaction: no
 * draft without its card. source.rowId is the booked record, or null for a
 * typed bill. Skips if the record has an open card or suggestion, or either
 * bill is gone.
 */
export async function raiseSuggestion(
  tx: Tx,
  orgId: string,
  source: { rowId: string | null; amount: string },
  draftId: string,
  olderId: string,
): Promise<void> {
  if (source.rowId !== null) {
    const [existing] = await tx
      .select({ id: documentFlags.id })
      .from(documentFlags)
      .where(
        and(
          eq(documentFlags.orgId, orgId),
          eq(documentFlags.inboxItemId, source.rowId),
          or(
            eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
            eq(documentFlags.kind, DOCUMENT_FLAG_KIND.SUGGESTED_MATCH),
          ),
        ),
      )
      .limit(1);
    if (existing) return;
  }
  const older = await lockBill(tx, orgId, olderId);
  if (!older || !(await lockBill(tx, orgId, draftId))) return;
  await tx
    .insert(documentFlags)
    .values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.SUGGESTED_MATCH,
      documentId: draftId,
      relatedDocumentId: olderId,
      inboxItemId: source.rowId,
      detailJson: {
        documentAmount: source.amount,
        canonicalAmount: signedBillTotal(older),
        reason: "suggested",
      },
    })
    .onConflictDoNothing();
}

/** "Different" on a suggestion card only closes it. */
export async function dismissSuggestion(
  db: Db,
  orgId: string,
  flagId: string,
): Promise<ResolveFlagResult> {
  const closed = await closeFlag(
    db,
    orgId,
    flagId,
    DOCUMENT_FLAG_STATUS.DISMISSED,
  );
  return { kind: closed ? "dismissed" : "not_found" };
}
