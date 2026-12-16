import { AsyncLocalStorage } from "node:async_hooks";

import { createLockClient } from "@opentab/db";

/** Thrown when an ingest cannot get its organisation's turn in time. */
export class OrgLockTimeoutError extends Error {
  constructor() {
    super("Another document import for this organisation is taking too long");
    this.name = "OrgLockTimeoutError";
  }
}

/** Thrown when a locked callback asks for the lock of another organisation. */
export class NestedOrgLockError extends Error {
  constructor() {
    super("A document import cannot nest another organisation's turn");
    this.name = "NestedOrgLockError";
  }
}

type LockClient = ReturnType<typeof createLockClient>;

let client: LockClient | undefined;

/**
 * The lock one outer call holds. `active` is true only while its transaction
 * runs: a callback that outlives the call and still sees the store must take
 * the lock again.
 */
interface HeldLock {
  orgId: string;
  active: boolean;
}

const heldLock = new AsyncLocalStorage<HeldLock>();

/** Created on first use, so importing this module (or building) opens nothing. */
function getClient(): LockClient {
  client ??= createLockClient(process.env.DATABASE_URL!);
  return client;
}

// QUEUE_TIMEOUT: no free lock connection in time. 55P03: the lock itself
// was not free in time (`lock_timeout`).
function isTimeout(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "QUEUE_TIMEOUT" || code === "55P03";
}

/**
 * Runs `fn` while holding a database lock for `orgId`, so ingests of one
 * organisation take turns and other organisations do not wait. The lock is
 * held by a transaction on a separate small connection pool and goes on
 * commit, rollback or a dropped connection, so a crashed worker cannot leave
 * it behind.
 *
 * A turn can last at most five minutes (`idle_in_transaction_session_timeout`).
 * If `fn` runs longer, the lock is gone while it still runs, and the call
 * rejects after the work is done. Running the same record again then returns
 * `duplicate`, which is correct.
 *
 * Throws `OrgLockTimeoutError` before `fn` runs when the turn does not come
 * in about two minutes.
 *
 * A nested call for the same org runs `fn` directly, because it already holds
 * the lock. A nested call for another org throws `NestedOrgLockError` before
 * it takes any lock: one org per call chain, because a second lock would
 * take a second connection from the small pool (10), and two chains that take
 * orgs in opposite order would wait on each other. Nested same-org calls are
 * not serialised among themselves, so inside a locked callback await them one
 * at a time and never run write paths with `Promise.all`. A callback that is
 * still running after the outer call returned no longer holds the lock, so
 * its own call takes the lock like a top-level call.
 */
export async function withOrgLock<T>(
  orgId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const outer = heldLock.getStore();
  if (outer?.active) {
    if (outer.orgId === orgId) return fn();
    throw new NestedOrgLockError();
  }
  const mine: HeldLock = { orgId, active: false };
  let started = false;
  try {
    return await getClient().begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended(${"documents:" + orgId}::text, 0))`;
      started = true;
      mine.active = true;
      try {
        return await heldLock.run(mine, fn);
      } finally {
        mine.active = false;
      }
    });
  } catch (error) {
    if (!started && isTimeout(error)) throw new OrgLockTimeoutError();
    throw error;
  } finally {
    mine.active = false;
  }
}
