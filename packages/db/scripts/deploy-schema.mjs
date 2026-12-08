// Deploys the database schema from the committed migrations.
//
// - empty database, or one with a migration history: apply pending migrations
// - tables but no history (made by `drizzle-kit push`): one last push, then
//   record every migration in the journal as applied
//
// Exits non-zero with one clear line on any failure. Never prints the URL.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migrationsFolder = join(root, "migrations");
const LOCK_KEY = 72040011;
const LOCK_WAIT_MS = 5 * 60_000;
const PUSH_TIMEOUT_MS = 2 * 60_000;

const url = process.env.DATABASE_URL;
if (!url) fail("DATABASE_URL is not set");

// lock_timeout: a migration that waits on a table lock (a running backup)
// fails and rolls back instead of blocking the deploy for good.
const sql = postgres(url, {
  max: 1,
  onnotice: () => {},
  connect_timeout: 30,
  connection: { lock_timeout: 60_000 },
});

// Newest migration a push-made database can be baselined at. Push brings the
// schema to the current code, so recording later migrations as applied would
// skip any data SQL they hold.
const BASELINE_WHEN = 1796722752543;

function fail(message) {
  console.error(`db:deploy failed: ${message}`);
  process.exit(1);
}

// Error text can carry the host or password (connection errors): redact.
function scrub(text) {
  let out = String(text);
  try {
    const u = new URL(url);
    for (const secret of [
      u.password,
      decodeURIComponent(u.password),
      u.hostname,
    ]) {
      if (secret && secret.length >= 4) out = out.split(secret).join("***");
    }
  } catch {
    // unparsable URL: nothing to redact
  }
  // Connection errors name the address ("connect ECONNREFUSED 10.0.0.5:5432").
  return out.replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, "***");
}

async function takeLock() {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    const [{ ok }] = await sql`select pg_try_advisory_lock(${LOCK_KEY}) as ok`;
    if (ok) return;
    if (Date.now() > deadline)
      throw new Error("another deploy holds the lock for over 5 minutes");
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// Last push on a database that has no history. Closed stdin, no --force and a
// time limit, so a data-loss question cannot hang the deploy. The output must
// say the push finished: a push that skips a data-loss step may exit with 0.
function pushLastTime() {
  const kit = join(root, "node_modules", "drizzle-kit", "bin.cjs");
  const r = spawnSync(process.execPath, [kit, "push"], {
    cwd: root,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: PUSH_TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  const out = scrub(`${r.stdout ?? ""}${r.stderr ?? ""}`);
  console.log(out);
  if (r.error)
    throw new Error(
      `drizzle-kit push did not finish (${r.error.code ?? r.error.message})`,
    );
  if (r.status !== 0)
    throw new Error(`drizzle-kit push exited with ${r.status}`);
  if (/data[- ]?loss/i.test(out))
    throw new Error("drizzle-kit push stopped at a data-loss warning");
  if (!/Changes applied|No changes detected/.test(out)) {
    throw new Error(
      "drizzle-kit push did not report that it applied everything",
    );
  }
}

async function recordAll() {
  const files = readMigrationFiles({ migrationsFolder });
  await sql.begin(async (tx) => {
    await tx`create schema if not exists drizzle`;
    await tx`create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)`;
    for (const f of files) {
      await tx`insert into drizzle.__drizzle_migrations (hash, created_at) values (${f.hash}, ${String(f.folderMillis)}::bigint)`;
    }
  });
  console.log(`db:deploy: recorded ${files.length} migrations as applied`);
}

try {
  await takeLock();
  const [{ has_tables, has_table }] = await sql`
    select
      exists (select 1 from information_schema.tables
              where table_schema = 'public' and table_type = 'BASE TABLE') as has_tables,
      to_regclass('drizzle.__drizzle_migrations') is not null as has_table`;
  const has_history = has_table
    ? (await sql`select 1 from drizzle.__drizzle_migrations limit 1`).length > 0
    : false;
  if (has_tables && !has_history) {
    if (
      readMigrationFiles({ migrationsFolder }).at(-1).folderMillis >
      BASELINE_WHEN
    ) {
      throw new Error(
        "tables but no migration history, and newer migrations exist: deploy the release that introduced db:deploy first",
      );
    }
    console.log(
      "db:deploy: tables but no migration history, running the last push",
    );
    pushLastTime();
    await recordAll();
  } else {
    await migrate(drizzle(sql), { migrationsFolder });
    console.log("db:deploy: migrations applied");
  }
  // The migrator silently skips a migration whose `when` is not later than the
  // newest applied one: fail instead of reporting success.
  const done = new Set(
    (await sql`select created_at from drizzle.__drizzle_migrations`).map((r) =>
      String(r.created_at),
    ),
  );
  const skipped = readMigrationFiles({ migrationsFolder }).filter(
    (f) => !done.has(String(f.folderMillis)),
  );
  if (skipped.length) {
    throw new Error(
      `${skipped.length} migration(s) skipped: \`when\` is not later than the newest applied one`,
    );
  }
} catch (err) {
  await sql.end({ timeout: 5 }).catch(() => {});
  // drizzle wraps the Postgres error: its message is only the failed query.
  const cause = err?.cause?.message ? `: ${err.cause.message}` : "";
  fail(scrub(`${err?.message ?? err}${cause}`));
}
await sql.end({ timeout: 5 });
