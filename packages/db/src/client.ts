import { drizzle } from "drizzle-orm/postgres-js";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import postgres from "postgres";
import * as schema from "./schema/index";

/**
 * JIT is off: per-document subqueries push estimated cost over jit_above_cost,
 * and compiling takes seconds for a query of milliseconds.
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
 * Own pool: waiters hold a connection while the lock holder needs the shared
 * one. `queue_timeout` is in seconds, the other two in milliseconds: 1 min
 * queued, 1 min at the lock, 5 min idle while holding it.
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
