import type { Db } from "@opentab/db";
import { recordActivityInTx } from "@/lib/activities";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import type { Kind } from "@/lib/books";

export type DocumentActivityType =
  | typeof ACTIVITY_TYPE.DOCUMENT_CREATED
  | typeof ACTIVITY_TYPE.DOCUMENT_UPDATED
  | typeof ACTIVITY_TYPE.DOCUMENT_ISSUED
  | typeof ACTIVITY_TYPE.DOCUMENT_SENT
  | typeof ACTIVITY_TYPE.DOCUMENT_VOIDED
  | typeof ACTIVITY_TYPE.DOCUMENT_DELETED
  | typeof ACTIVITY_TYPE.DOCUMENT_RESTORED
  | typeof ACTIVITY_TYPE.DOCUMENT_PAID
  | typeof ACTIVITY_TYPE.DOCUMENT_PAYMENT_VOIDED
  | typeof ACTIVITY_TYPE.DOCUMENT_SUBMISSION_RESOLVED;

/** The activity type of a document act; an act without its own type (a quote's accept or reject) is an update. */
export const ACT_ACTIVITY: Record<string, DocumentActivityType> = {
  issue: ACTIVITY_TYPE.DOCUMENT_ISSUED,
  send: ACTIVITY_TYPE.DOCUMENT_SENT,
  void: ACTIVITY_TYPE.DOCUMENT_VOIDED,
  delete: ACTIVITY_TYPE.DOCUMENT_DELETED,
  restore: ACTIVITY_TYPE.DOCUMENT_RESTORED,
};

/**
 * Writes the history row of a document write in the command's own transaction,
 * so a refusal or a dry run (both roll back) leaves none and a failed row
 * rolls the write back. The payload holds the kind and plain facts, no text a
 * user typed.
 */
export function recordDocumentActivity(
  ctx: {
    db: Db;
    principal: { orgId: string; userId?: string | null };
  },
  entry: {
    kind: Kind;
    id: string;
    type: DocumentActivityType;
    payload?: Record<string, unknown>;
  },
): Promise<void> {
  return recordActivityInTx(ctx.db, {
    orgId: ctx.principal.orgId,
    entityType: ENTITY_TYPE.DOCUMENT,
    entityId: entry.id,
    userId: ctx.principal.userId ?? null,
    type: entry.type,
    payload: { kind: entry.kind, ...entry.payload },
  });
}
