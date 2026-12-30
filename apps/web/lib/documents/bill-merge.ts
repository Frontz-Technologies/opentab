import {
  and,
  asc,
  eq,
  isNotNull,
  ne,
  TransactionRollbackError,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  activities,
  documentFlags,
  inboundDocuments,
  DOCUMENT_FLAG_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  InvalidContentError,
  mergeBills,
  PeriodClosedError,
} from "@/lib/books";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { fillBillVat } from "./bill-fill";
import { closeFlag } from "./close-flag";
import type { ResolveFlagResult } from "./flags";
import type { Tx } from "./link";
import type { AfterLink } from "./missing-vat";

/** Whether a person changed the document since it was made. */
async function editedByPerson(tx: Tx, orgId: string, id: string) {
  const [edit] = await tx
    .select({ id: activities.id })
    .from(activities)
    .where(
      and(
        eq(activities.orgId, orgId),
        eq(activities.entityType, ENTITY_TYPE.DOCUMENT),
        eq(activities.entityId, id),
        eq(activities.type, ACTIVITY_TYPE.DOCUMENT_UPDATED),
        isNotNull(activities.userId),
      ),
    )
    .limit(1);
  return !!edit;
}

/** Records and every other card about the newer bill now name the older one. */
async function moveRecordsAndCards(
  tx: Tx,
  orgId: string,
  ids: { keepId: string; dropId: string; flagId: string },
): Promise<InboundDocument[]> {
  const moved = await tx
    .update(inboundDocuments)
    .set({ documentId: ids.keepId, updatedAt: new Date() })
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.documentId, ids.dropId),
      ),
    )
    .returning();
  const ofDrop = (column: AnyPgColumn) =>
    and(
      eq(documentFlags.orgId, orgId),
      ne(documentFlags.id, ids.flagId),
      eq(column, ids.dropId),
    );
  await tx
    .update(documentFlags)
    .set({ documentId: ids.keepId })
    .where(ofDrop(documentFlags.documentId));
  await tx
    .update(documentFlags)
    .set({ relatedDocumentId: ids.keepId })
    .where(ofDrop(documentFlags.relatedDocumentId));
  return moved;
}

/**
 * "Same document" on two bills: the older one stays and takes the newer one's
 * files, records, credits and payment, and the VAT its record states. All or
 * nothing, in one transaction.
 */
export async function mergeSuggestedBills(
  db: Db,
  orgId: string,
  flag: { id: string; documentId: string; relatedDocumentId: string },
  afterLink?: AfterLink,
): Promise<ResolveFlagResult> {
  const ids = {
    keepId: flag.relatedDocumentId,
    dropId: flag.documentId,
    flagId: flag.id,
  };
  return db
    .transaction(async (tx): Promise<ResolveFlagResult> => {
      if (await editedByPerson(tx, orgId, ids.dropId)) {
        return { kind: "unsupported", reason: "draft_edited" };
      }
      await mergeBills(tx, { orgId, ...ids }, async () => {
        const moved = await moveRecordsAndCards(tx, orgId, ids);
        for (const row of moved.sort((a, b) => a.id.localeCompare(b.id))) {
          const fill = afterLink?.prepare?.(row);
          if (fill) {
            await fillBillVat(tx, orgId, ids.keepId, row, fill.replacement);
          }
        }
      });
      const closed = await closeFlag(
        tx,
        orgId,
        flag.id,
        DOCUMENT_FLAG_STATUS.RESOLVED,
      );
      // Settled from another tab meanwhile: nothing of this stays.
      if (!closed) return tx.rollback();
      return { kind: "resolved" };
    })
    .catch((err: unknown): ResolveFlagResult => {
      if (err instanceof TransactionRollbackError) return { kind: "not_found" };
      if (err instanceof PeriodClosedError) {
        return { kind: "unsupported", reason: "build_period_closed" };
      }
      if (err instanceof InvalidContentError) {
        return { kind: "unsupported", reason: "merge_refused" };
      }
      throw err;
    });
}
