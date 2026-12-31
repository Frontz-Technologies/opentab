import { and, eq, isNotNull } from "drizzle-orm";
import { activities } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";

/** The header fields that change what a document's amounts mean. */
const AMOUNT_FIELDS = ["currencyCode", "pricesIncludeTax"];

/**
 * Whether one saved edit touched amounts or lines. A payload that does not say
 * counts as one: only an edit known to leave them is let through.
 */
function touchesAmounts(payload: unknown): boolean {
  const p = payload as { lines?: unknown; fields?: unknown } | null;
  if (p?.lines !== false) return true;
  const fields = Array.isArray(p.fields) ? p.fields : [];
  return fields.some((f) => AMOUNT_FIELDS.includes(f));
}

/**
 * Whether a person changed the amounts or lines of a document since it was
 * made. A category, a note or a payment is not such an edit.
 */
export async function amountsEditedByPerson(
  db: Pick<Db, "select">,
  orgId: string,
  documentId: string,
): Promise<boolean> {
  const edits = await db
    .select({ payload: activities.payload })
    .from(activities)
    .where(
      and(
        eq(activities.orgId, orgId),
        eq(activities.entityType, ENTITY_TYPE.DOCUMENT),
        eq(activities.entityId, documentId),
        eq(activities.type, ACTIVITY_TYPE.DOCUMENT_UPDATED),
        isNotNull(activities.userId),
      ),
    );
  return edits.some((e) => touchesAmounts(e.payload));
}
