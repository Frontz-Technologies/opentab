import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "./schema/index";

export type TestDatabase = ReturnType<typeof drizzle<typeof schema>>;

// `import.meta.dirname` and not `import.meta.url`, which is not a file URL in jsdom tests.
const migrationsFolder = join(import.meta.dirname, "..", "migrations");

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

export type TestRole = "opentab_app" | "opentab_system";

// Tests connect as the superuser, which skips row-level security. Switch to a
// runtime role to see what that role sees; one statement per call.
export async function asRole(db: TestDatabase, role: TestRole): Promise<void> {
  await db.execute(sql`set role ${sql.identifier(role)}`);
}

export async function resetRole(db: TestDatabase): Promise<void> {
  await db.execute(sql`reset role`);
}
