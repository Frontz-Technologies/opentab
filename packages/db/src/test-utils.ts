import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { applyAccess } from "../scripts/access.mjs";
import * as schema from "./schema/index";

export type TestDatabase = ReturnType<typeof drizzle<typeof schema>>;

/**
 * Names the country and currency a test does not care about, because the
 * columns have no default. Switzerland has no country package, so no country
 * rule applies.
 */
export function testOrg<T extends object>(
  values: T,
): Omit<{ countryCode: string; defaultCurrency: string }, keyof T> & T {
  return { countryCode: "CH", defaultCurrency: "EUR", ...values };
}

// `import.meta.dirname` and not `import.meta.url`, which is not a file URL in jsdom tests.
const migrationsFolder = join(import.meta.dirname, "..", "migrations");

/** The rights deploys set after the migrations (db-sync runs the same function). */
export function grantAccess(
  db: TestDatabase,
  warn: (message: string) => void = (m) => {
    throw new Error(`unexpected access warning: ${m}`);
  },
  backupLogin?: string | null,
): Promise<void> {
  return db.transaction((tx) =>
    applyAccess(async (text) => (await tx.execute(sql.raw(text))).rows, {
      warn,
      backupLogin,
    }),
  );
}

let template: Promise<Blob> | undefined;

// Runs the migrations that deploys run (schema and system reference rows), once
// per test file. Every test database is then loaded from this dump, which is
// much faster than migrating again.
function buildTemplate(): Promise<Blob> {
  template ??= (async () => {
    const pglite = new PGlite();
    try {
      const db = drizzle(pglite, { schema });
      await migrate(db, { migrationsFolder });
      await grantAccess(db);
      return await pglite.dumpDataDir("none");
    } finally {
      await pglite.close();
    }
  })();
  return template;
}

export async function createTestDb(): Promise<{
  db: TestDatabase;
  teardown: () => Promise<void>;
}> {
  const pglite = new PGlite({ loadDataDir: await buildTemplate() });
  const db = drizzle(pglite, { schema });
  return {
    db,
    teardown: async () => {
      await pglite.close();
    },
  };
}

/**
 * A database as a deploy left it before a later migration: migrated up to and
 * including the entry whose tag ends with `lastTag`, without the rights (the
 * access script of this branch may name tables that do not exist yet). Put data in, then call
 * `upgrade()` to run the rest, as the next deploy does.
 */
export async function createTestDbAt(lastTag: string): Promise<{
  db: TestDatabase;
  upgrade: () => Promise<void>;
  teardown: () => Promise<void>;
}> {
  const journalPath = join(migrationsFolder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: { tag: string }[];
  };
  const last = journal.entries.findIndex((e) => e.tag.endsWith(lastTag));
  if (last < 0) throw new Error(`no migration ends with ${lastTag}`);
  const partial = mkdtempSync(join(tmpdir(), "migrations-at-"));
  cpSync(migrationsFolder, partial, { recursive: true });
  writeFileSync(
    join(partial, "meta", "_journal.json"),
    JSON.stringify({ ...journal, entries: journal.entries.slice(0, last + 1) }),
  );
  const pglite = new PGlite();
  const db = drizzle(pglite, { schema });
  try {
    await migrate(db, { migrationsFolder: partial });
  } finally {
    rmSync(partial, { recursive: true, force: true });
  }
  return {
    db,
    upgrade: async () => {
      await migrate(db, { migrationsFolder });
      await grantAccess(db);
    },
    teardown: async () => {
      await pglite.close();
    },
  };
}

export type TestRole = "opentab_app" | "opentab_system" | "opentab_backup";

// Tests connect as the superuser, which skips row-level security. Switch to a
// runtime role to see what that role sees; one statement per call.
export async function asRole(db: TestDatabase, role: TestRole): Promise<void> {
  await db.execute(sql`set role ${sql.identifier(role)}`);
}

export async function resetRole(db: TestDatabase): Promise<void> {
  await db.execute(sql`reset role`);
}
