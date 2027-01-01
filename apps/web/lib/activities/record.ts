import type { Db } from "@opentab/db";
import { activities } from "@opentab/db/schema";
import type { ActivityType, EntityType } from "@/lib/entities";

export interface RecordActivityInput {
  orgId: string;
  entityType: EntityType;
  entityId: string;
  // null for cron / system / webhook writes; sets isSystem=true.
  userId: string | null;
  type: ActivityType;
  payload?: Record<string, unknown>;
}

/**
 * Writes the audit row in the caller's transaction and lets failures propagate,
 * so an untraceable change rolls back.
 */
export async function recordActivityInTx(
  tx: Pick<Db, "insert">,
  input: RecordActivityInput,
): Promise<void> {
  await tx.insert(activities).values({
    orgId: input.orgId,
    entityType: input.entityType,
    entityId: input.entityId,
    userId: input.userId,
    type: input.type,
    payload: input.payload ?? null,
    isSystem: input.userId === null,
  });
}
