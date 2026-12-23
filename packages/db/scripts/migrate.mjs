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
const MIGRATE_LOCK = 924000;

/**
 * Runs applyAccess in one transaction on a connection of its own. Not `client.begin`: postgres.js
 * remembers the first failed query of a `begin` and rethrows it at the end, also when the caller
 * handled it (a refused statement inside a savepoint), which would fail a run that only warns.
 */
export async function syncAccess(client, warn) {
  const conn = await client.reserve();
  try {
    await conn.unsafe("BEGIN");
    try {
      await applyAccess((text) => conn.unsafe(text), { warn });
      await conn.unsafe("COMMIT");
    } catch (err) {
      await conn.unsafe("ROLLBACK").catch(() => {});
      throw err;
    }
  } finally {
    conn.release();
  }
}

/** Runs the migrations; returns the process exit code and writes any error to stderr. */
export async function runMigrations(
  url = process.env.DATABASE_URL,
  { run, stderr = process.stderr, folder = migrationsFolder } = {},
) {
  if (!url) {
    stderr.write("db:migrate failed: DATABASE_URL is not set\n");
    return 1;
  }
  const client = postgres(url, { max: 2 });
  let lock;
  try {
    const migrateLocked =
      run ??
      (async (db, config) => {
        lock = await client.reserve();
        await lock.unsafe(`SELECT pg_advisory_lock(${MIGRATE_LOCK})`);
        await migrate(db, config);
      });
    await migrateLocked(drizzle(client), { migrationsFolder: folder });
    // After the migrations commit; a failure here stops the deploy, and a rerun repairs it.
    await syncAccess(client, (m) => stderr.write(`db:migrate warning: ${m}\n`));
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
    lock?.release();
    await client.end({ timeout: 5 });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runMigrations();
}
