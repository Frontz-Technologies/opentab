import { join } from "node:path";
import { PGlite, type PGliteOptions } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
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
const ORG_DEFAULTS = {
  countryCode: "CH",
  defaultCurrency: "EUR",
  timeZone: "UTC",
};

export function testOrg<T extends object>(
  values: T,
): Omit<typeof ORG_DEFAULTS, keyof T> & T {
  return { ...ORG_DEFAULTS, ...values };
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

/** A PGlite with the extensions the migration creates. */
export function newPGlite(options: PGliteOptions = {}): PGlite {
  return new PGlite({
    ...options,
    extensions: { btree_gist, ...options.extensions },
  });
}

let template: Promise<Blob> | undefined;

// Runs the migrations that deploys run (schema and system reference rows), once
// per test file. Every test database is then loaded from this dump, which is
// much faster than migrating again.
function buildTemplate(): Promise<Blob> {
  template ??= (async () => {
    const pglite = newPGlite();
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
  const pglite = newPGlite({ loadDataDir: await buildTemplate() });
  const db = drizzle(pglite, { schema });
  return {
    db,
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
