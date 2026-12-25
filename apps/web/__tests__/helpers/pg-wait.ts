import { expect, vi } from "vitest";
import { sql } from "drizzle-orm";
import type { TestDatabase } from "@opentab/db/test-utils";

/** How many backends wait for a lock that is not granted yet. */
export async function countBlocked(db: TestDatabase): Promise<number> {
  const result = await db.execute(
    sql`select count(*)::int as n from pg_locks where not granted`,
  );
  return (result.rows[0] as { n: number }).n;
}

/**
 * Resolves once one more backend waits for a lock than `before`, read with
 * `countBlocked` before the call under test started. The call is then
 * blocked behind the lock the test holds: no fixed pause stands for it.
 */
export function waitUntilBlocked(
  db: TestDatabase,
  before: number,
): Promise<void> {
  return vi.waitFor(
    async () => expect(await countBlocked(db)).toBeGreaterThan(before),
    { timeout: 10_000, interval: 20 },
  );
}
