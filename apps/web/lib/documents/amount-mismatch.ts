import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
} from "@opentab/db/schema";
import { closeFlag } from "./close-flag";
import type { Tx } from "./link";
import { openFlagId } from "./open-flag";
import type { Difference, FlagReason } from "./reconcile-types";

/**
 * The one place that raises `amount_mismatch`, in the caller's transaction; a
 * source row never gets a second one. `closeFlagId` is closed only when the
 * returned flag is open.
 */
export async function raiseAmountMismatch(
  tx: Tx,
  orgId: string,
  target: {
    expenseId: string | null;
    /** The bill in `document` the card is about, instead of an expense. */
    documentId?: string | null;
    inboundDocumentId: string;
    documentAmount: string;
    canonicalAmount: string | null;
    documentVat?: string | null;
    canonicalVat?: string | null;
    differences?: Difference[];
    reason: FlagReason;
    closeFlagId?: string;
  },
): Promise<{ id: string; created: boolean }> {
  const [existing] = await tx
    .select({ id: documentFlags.id, status: documentFlags.status })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, target.inboundDocumentId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH),
      ),
    )
    .limit(1)
    .for("update");
  const [inserted] = existing
    ? []
    : await tx
        .insert(documentFlags)
        .values({
          orgId,
          kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
          expenseId: target.expenseId,
          documentId: target.documentId ?? null,
          inboundDocumentId: target.inboundDocumentId,
          detailJson: {
            documentAmount: target.documentAmount,
            canonicalAmount: target.canonicalAmount,
            documentVat: target.documentVat ?? null,
            canonicalVat: target.canonicalVat ?? null,
            ...(target.differences && { differences: target.differences }),
            reason: target.reason,
          },
        })
        .onConflictDoNothing()
        .returning({ id: documentFlags.id });
  const id =
    inserted?.id ??
    existing?.id ??
    (await openFlagId(
      tx,
      orgId,
      target.inboundDocumentId,
      DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
    ));
  // The caller's rollback undid the close of the settled flag: keep exactly one
  // open card per row.
  const open = inserted || existing?.status === DOCUMENT_FLAG_STATUS.OPEN;
  if (target.closeFlagId && id !== target.closeFlagId && open) {
    await closeFlag(
      tx,
      orgId,
      target.closeFlagId,
      DOCUMENT_FLAG_STATUS.RESOLVED,
    );
  }
  return { id, created: Boolean(inserted) };
}
