import { sql } from "drizzle-orm";
import type { Db } from "@opentab/db";

/**
 * One org, one kind of work, until commit. Call it first and never hold it
 * across a network call.
 */
export async function lockOrgWork(
  db: Db,
  work: string,
  orgId: string,
): Promise<void> {
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${work}:${orgId}`}, 0))`,
  );
}
