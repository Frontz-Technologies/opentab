import { sql } from "drizzle-orm";
import type { Db } from "@opentab/db";

/** Thrown when a write cannot get its organisation's turn in time. */
export class OrgLockTimeoutError extends Error {
  constructor() {
    super("Another document import for this organisation is taking too long");
    this.name = "OrgLockTimeoutError";
  }
}

/** The row changed after its rate was asked: left for the next run, like a busy turn. */
export class RecordMovedError extends OrgLockTimeoutError {}

// 55P03: the lock was not free in time (`lock_timeout`).
function isTimeout(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "55P03";
}

const lockKey = (orgId: string) =>
  sql`hashtextextended(${"documents:" + orgId}::text, 0)`;

/**
 * The organisation's turn, taken in the caller's own transaction and held
 * until it ends, so one org's document writes take turns. Take it before any
 * row lock.
 * `OrgLockTimeoutError` after 10 s, with the transaction still usable.
 */
export async function takeOrgTurn(tx: Db, orgId: string): Promise<void> {
  try {
    // A savepoint: a wait given up leaves the caller's transaction alive, and
    // a lock taken in it is held until the outer one ends.
    await tx.transaction(async (sp) => {
      await sp.execute(sql`set local lock_timeout = '10s'`);
      await sp.execute(sql`select pg_advisory_xact_lock(${lockKey(orgId)})`);
      await sp.execute(sql`set local lock_timeout to default`);
    });
  } catch (e) {
    if (isTimeout(e) || isTimeout((e as { cause?: unknown }).cause)) {
      throw new OrgLockTimeoutError();
    }
    throw e;
  }
}
