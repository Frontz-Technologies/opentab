// Applies the committed migrations. drizzle-kit migrate exits 1 without printing the
// database error, so this entry point reports it itself.
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { applyAccess } from "./access.mjs";

const migrationsFolder = fileURLToPath(
  new URL("../migrations", import.meta.url),
);

// One db-sync at a time per database: on an empty database two runs would race to create schemas.
// A transaction lock, so it ends with the connection, also behind a pooler that reuses sessions.
const MIGRATE_LOCK = 924000;
const LOCK_WAIT_MS = 60_000;

/**
 * Runs `fn(conn)` in one transaction on a connection of its own. Not `client.begin`: postgres.js
 * remembers the first failed query of a `begin` and rethrows it at the end, also when the caller
 * handled it (a refused statement inside a savepoint), which would fail a run that only warns.
 */
async function inTransaction(client, fn) {
  const conn = await client.reserve();
  try {
    await conn.unsafe("BEGIN");
    try {
      await fn(conn);
      await conn.unsafe("COMMIT");
    } catch (err) {
      await conn.unsafe("ROLLBACK").catch(() => {});
      throw err;
    }
  } finally {
    conn.release();
  }
}

// The login backups switch roles from: none when BACKUP_DATABASE_URL is set, else the user of
// SYSTEM_DATABASE_URL, else (undefined) the user of this run. Only the name is used, never the URL.
export function backupLogin(env = process.env) {
  if (env.BACKUP_DATABASE_URL) return null;
  if (!env.SYSTEM_DATABASE_URL) return undefined;
  try {
    return (
      decodeURIComponent(new URL(env.SYSTEM_DATABASE_URL).username) || undefined
    );
  } catch {
    return undefined;
  }
}

const runAccess = (conn, warn) =>
  applyAccess((text) => conn.unsafe(text), {
    warn,
    backupLogin: backupLogin(),
  });

/** Runs applyAccess in one transaction on a connection of its own. */
export function syncAccess(client, warn) {
  return inTransaction(client, (conn) => runAccess(conn, warn));
}

/** Runs the migrations; returns the process exit code and writes any error to stderr. */
export async function runMigrations(
  url = process.env.DATABASE_URL,
  {
    run,
    stderr = process.stderr,
    folder = migrationsFolder,
    lockWaitMs = LOCK_WAIT_MS,
  } = {},
) {
  if (!url) {
    stderr.write("db:migrate failed: DATABASE_URL is not set\n");
    return 1;
  }
  const client = postgres(url, { max: 2 });
  const warn = (m) => stderr.write(`db:migrate warning: ${m}\n`);
  try {
    const config = { migrationsFolder: folder };
    if (run) {
      await run(drizzle(client), config);
      // After the migrations commit; a failure here stops the deploy, and a rerun repairs it.
      await syncAccess(client, warn);
      return 0;
    }
    // The lock holder is one connection, in one transaction, from lock to commit. The migrations
    // use the other connection of the pool, so the holder never blocks them. It sits idle during
    // a long migration, so no idle-in-transaction timeout may cut it off.
    await inTransaction(client, async (conn) => {
      await conn.unsafe("SET LOCAL idle_in_transaction_session_timeout = 0");
      await conn.unsafe(`SET LOCAL lock_timeout = ${Number(lockWaitMs)}`);
      try {
        await conn.unsafe(`SELECT pg_advisory_xact_lock(${MIGRATE_LOCK})`);
      } catch (e) {
        if ((e?.code ?? e?.cause?.code) !== "55P03") throw e;
        throw new Error(
          `another db-sync is running (waited ${lockWaitMs / 1000}s for the migration lock).\n` +
            `Check for a stuck db-sync or migrate process: SELECT pid, state, query_start FROM pg_stat_activity WHERE pid IN (SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND objid = ${MIGRATE_LOCK}).`,
        );
      }
      await conn.unsafe("SET LOCAL lock_timeout = 0");
      await migrate(drizzle(client), config);
      await runAccess(conn, warn);
    });
    return 0;
  } catch (err) {
    const e =
      /** @type {{ message?: string; cause?: { message?: string }; query?: string }} */ (
        err
      );
    const detail = e.cause?.message ?? e.message ?? String(err);
    stderr.write(`db:migrate failed: ${detail}\n`);
    return 1;
  } finally {
    await client.end({ timeout: 5 });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runMigrations();
}
