import { sql } from "drizzle-orm";
import type { Db } from "@opentab/db";

/**
 * Takes a transaction-long lock for one organisation and one kind of work, so
 * a read, a decision and a write on it cannot interleave with another save.
 * Works with no row yet. Released at commit or rollback; call it first, and
 * never keep it across a network call.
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
