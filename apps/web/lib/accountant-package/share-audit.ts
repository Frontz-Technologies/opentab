import { and, desc, eq } from "drizzle-orm";
import { activities } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { createLogger } from "@/lib/logging";

const log = createLogger("accountant-share-audit");

export const SHARE_EVENT = {
  CREATED: ACTIVITY_TYPE.SHARE_CREATED,
  OPENED: ACTIVITY_TYPE.SHARE_OPENED,
  DOWNLOADED: ACTIVITY_TYPE.SHARE_DOWNLOADED,
  EMAILED: ACTIVITY_TYPE.SHARE_EMAILED,
  LOCKED: ACTIVITY_TYPE.SHARE_LOCKED,
  REVOKED: ACTIVITY_TYPE.SHARE_REVOKED,
} as const;

export type ShareEvent = (typeof SHARE_EVENT)[keyof typeof SHARE_EVENT];

/**
 * Writes one audit row for a share event. Best effort: a failed audit write
 * never undoes the action it describes. `userId` is null for the person who
 * opened the link (a system event). No address or user agent is stored, and
 * the payload never holds a token or a password.
 */
export async function recordShareEvent(input: {
  orgId: string;
  packageId: string;
  userId: string | null;
  type: ShareEvent;
  payload?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.insert(activities).values({
      orgId: input.orgId,
      entityType: ENTITY_TYPE.ACCOUNTANT_PACKAGE,
      entityId: input.packageId,
      userId: input.userId,
      type: input.type,
      payload: input.payload ?? null,
      isSystem: input.userId === null,
    });
  } catch (err) {
    log.error("share audit write failed", {
      orgId: input.orgId,
      packageId: input.packageId,
      type: input.type,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  }
}

export interface ShareEventRow {
  id: string;
  type: string;
  createdAt: Date;
  payload: Record<string, unknown> | null;
}

/** The newest share events of one package of this org. */
export async function listShareEvents(
  orgId: string,
  packageId: string,
  limit = 30,
): Promise<ShareEventRow[]> {
  return db
    .select({
      id: activities.id,
      type: activities.type,
      createdAt: activities.createdAt,
      payload: activities.payload,
    })
    .from(activities)
    .where(
      and(
        eq(activities.orgId, orgId),
        eq(activities.entityType, ENTITY_TYPE.ACCOUNTANT_PACKAGE),
        eq(activities.entityId, packageId),
      ),
    )
    .orderBy(desc(activities.createdAt))
    .limit(limit);
}
