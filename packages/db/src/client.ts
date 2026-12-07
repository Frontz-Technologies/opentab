import { drizzle } from "drizzle-orm/postgres-js";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import postgres from "postgres";
import * as schema from "./schema/index";

export function createDb(connectionString: string) {
  const client = postgres(connectionString);
  return drizzle(client, { schema });
}

export type Database = ReturnType<typeof createDb>;

/**
 * A small separate connection pool for advisory locks. It must stay apart
 * from the shared pool: lock waiters hold their connection while they wait,
 * and the lock holder needs the shared pool to do its work.
 *
 * One process runs at most 10 ingests at once, whatever the organisation.
 * If one organisation fills all 10 (waiting behind a slow draft), ingests
 * for other organisations queue until a connection frees, at most a minute.
 *
 * `queue_timeout` is in seconds and `lock_timeout` in milliseconds, so a
 * waiter gives up after about a minute in the queue plus a minute at the lock.
 * `idle_in_transaction_session_timeout` ends a turn that holds the lock for
 * more than five minutes.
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
 * Common Postgres-flavoured Drizzle DB type satisfied by BOTH the
 * production `postgres-js` client and the `pglite` in-memory client
 * used in tests. Use this for `dbInstance` parameters in `apps/web/lib`
 * so test code can pass a `TestDatabase` without `as any` and without
 * widening to a generic that drops schema relations.
 */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
