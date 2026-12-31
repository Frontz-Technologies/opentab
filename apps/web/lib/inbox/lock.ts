import { AsyncLocalStorage } from "node:async_hooks";

import { sql } from "drizzle-orm";
import { createLockClient, type Db } from "@opentab/db";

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
 * Per-org database lock held by the outermost call. A callback outliving the
 * call must take the lock again.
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

const lockKey = (orgId: string) =>
  sql`hashtextextended(${"documents:" + orgId}::text, 0)`;

/**
 * The organisation's turn, taken in the caller's own transaction and held
 * until it ends: for a write that must be one transaction, such as a
 * capability's. The same lock as `withOrgLock`; take it before any row lock.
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

/**
 * Runs `fn` holding a per-org lock, so one org's ingests take turns; other orgs
 * do not wait. The lock goes on commit, rollback or a dropped connection.
 * A turn lasts at most 5 minutes (`idle_in_transaction_session_timeout`): a
 * longer `fn` loses the lock and the call rejects after the work is done (a
 * rerun returns `duplicate`). `OrgLockTimeoutError` before `fn` if no turn in
 * ~2 minutes.
 * Nested same-org calls run `fn` directly and are not serialised: await them
 * one at a time, never `Promise.all`. A nested other org throws
 * `NestedOrgLockError`: one org per chain, as the pool has 10 connections and
 * opposite lock orders would deadlock.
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
