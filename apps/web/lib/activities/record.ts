import { db } from "@/lib/db";
import type { Db } from "@opentab/db";
import { activities } from "@opentab/db/schema";
import { createLogger } from "@/lib/logging";
import type { ActivityType, EntityType } from "@/lib/entities";

const log = createLogger("activities");

export interface RecordActivityInput {
  orgId: string;
  entityType: EntityType;
  entityId: string;
  // null for cron / system / webhook writes; sets isSystem=true.
  userId: string | null;
  type: ActivityType;
  payload?: Record<string, unknown>;
}

// Best-effort audit writer: insert failures must not reach the caller, since
// the parent action has already committed its own write. With `tx` the row is
// written on that open transaction's connection, in a savepoint, so a failed
// insert neither takes a second connection nor aborts the caller's transaction.
export async function recordActivity(
  input: RecordActivityInput,
  tx?: Db,
): Promise<void> {
  try {
    const values = {
      orgId: input.orgId,
      entityType: input.entityType,
      entityId: input.entityId,
      userId: input.userId,
      type: input.type,
      payload: input.payload ?? null,
      isSystem: input.userId === null,
    };
    if (tx) {
      await tx.transaction((savepoint) =>
        savepoint.insert(activities).values(values),
      );
    } else {
      await db.insert(activities).values(values);
    }
  } catch (err) {
    log.error("activity write failed", {
      orgId: input.orgId,
      entityType: input.entityType,
      entityId: input.entityId,
      type: input.type,
      errorName: err instanceof Error ? err.name : "Unknown",
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Writes the audit row in the caller's transaction and lets failures propagate,
 * so an untraceable change rolls back. See recordActivity for the best-effort
 * variant.
 */
export async function recordActivityInTx(
  tx: Pick<typeof db, "insert">,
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
