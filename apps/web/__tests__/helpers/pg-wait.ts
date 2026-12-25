import { expect, vi } from "vitest";
import { sql } from "drizzle-orm";
import type { TestDatabase } from "@opentab/db/test-utils";

/** The backend pid of the connection `db` (a transaction) runs on. */
export async function backendPid(db: TestDatabase): Promise<number> {
  const result = await db.execute(sql`select pg_backend_pid() as pid`);
  return (result.rows[0] as { pid: number }).pid;
}

/**
 * Resolves once a backend waits for a lock the backend `holderPid` holds, read
 * from pg_blocking_pids. The call under test is then blocked behind the lock
 * the test keeps: no fixed pause stands for it, and no other test file's
 * waiting backend counts.
 */
export function waitUntilBlockedBy(
  db: TestDatabase,
  holderPid: number,
): Promise<void> {
  return vi.waitFor(
    async () => {
      const result = await db.execute(
        sql`select count(*)::int as n from pg_stat_activity where ${holderPid} = any(pg_blocking_pids(pid))`,
      );
      expect((result.rows[0] as { n: number }).n).toBeGreaterThan(0);
    },
    { timeout: 10_000, interval: 20 },
  );
}
