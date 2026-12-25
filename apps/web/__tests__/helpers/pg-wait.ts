import { expect, vi } from "vitest";
import { sql } from "drizzle-orm";
import type { TestDatabase } from "@opentab/db/test-utils";

/** The rows of a result: the app's driver returns an array, PGlite an object with `rows`. */
const rowsOf = <T>(result: unknown): T[] =>
  Array.isArray(result) ? (result as T[]) : (result as { rows: T[] }).rows;

/** The backend pid of the connection `db` (a transaction) runs on. */
export async function backendPid(db: TestDatabase): Promise<number> {
  const result = await db.execute(sql`select pg_backend_pid() as pid`);
  return rowsOf<{ pid: number }>(result)[0].pid;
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
      expect(rowsOf<{ n: number }>(result)[0].n).toBeGreaterThan(0);
    },
    { timeout: 10_000, interval: 20 },
  );
}
