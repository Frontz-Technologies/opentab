import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { activities } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { inOrg } from "@/lib/tenancy";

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
 * Best effort: a failed audit write never undoes the action it describes.
 * userId is null for the link opener (system event). Never store addresses,
 * user agents, tokens, or passwords. A command passes its transaction as
 * `conn`: the write then runs in a savepoint of it, so a failed write rolls
 * back alone.
 */
export async function recordShareEvent(
  input: {
    orgId: string;
    packageId: string;
    userId: string | null;
    type: ShareEvent;
    payload?: Record<string, unknown>;
  },
  conn?: Db,
): Promise<void> {
  const insert = (target: Db) =>
    target.insert(activities).values({
      orgId: input.orgId,
      entityType: ENTITY_TYPE.ACCOUNTANT_PACKAGE,
      entityId: input.packageId,
      userId: input.userId,
      type: input.type,
      payload: input.payload ?? null,
      isSystem: input.userId === null,
    });
  try {
    // Its own scope for the event's organisation: a failed write rolls back
    // alone and cannot spoil the caller's work.
    if (conn) await conn.transaction((tx) => insert(tx as unknown as Db));
    else await inOrg({ orgId: input.orgId }, insert);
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
  conn: Db = db,
): Promise<ShareEventRow[]> {
  return conn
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
