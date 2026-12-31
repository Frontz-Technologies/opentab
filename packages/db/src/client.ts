import { drizzle } from "drizzle-orm/postgres-js";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import postgres from "postgres";
import * as schema from "./schema/index";

/**
 * JIT is off: once a table has statistics, the reports' subqueries per document
 * put their estimated cost far over jit_above_cost, and PostgreSQL then spends
 * seconds compiling a query that runs in milliseconds.
 */
export function createDb(connectionString: string, options?: { max?: number }) {
  const client = postgres(connectionString, {
    ...options,
    // A string: the driver leaves a false value out.
    connection: { jit: "off" },
  });
  return drizzle(client, { schema });
}

export type Database = ReturnType<typeof createDb>;

/**
 * Separate pool for advisory locks: waiters hold a connection while waiting,
 * and the lock holder needs the shared pool to do its work. queue_timeout is
 * seconds, lock_timeout is milliseconds: a waiter gives up after ~1 min queued
 * plus ~1 min at the lock. One process runs at most 10 ingests; if one org
 * fills them, others queue. idle_in_transaction_session_timeout ends a turn
 * holding the lock for over five minutes.
 */
export function createLockClient(connectionString: string) {
  return postgres(connectionString, {
    max: 10,
    queue_timeout: 60,
    connection: {
      lock_timeout: 60_000,
      idle_in_transaction_session_timeout: 300_000,
    },
  });
}

/**
 * Shared Drizzle type for both the postgres-js client and the pglite test
 * client, so dbInstance params accept a TestDatabase without casts.
 */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
