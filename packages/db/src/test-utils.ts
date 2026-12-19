import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "./schema/index";

export type TestDatabase = ReturnType<typeof drizzle<typeof schema>>;

// `import.meta.dirname` and not `import.meta.url`, which is not a file URL in jsdom tests.
const migrationsFolder = join(import.meta.dirname, "..", "migrations");

let template: Promise<Blob> | undefined;

// Runs the migrations that deploys run, once per test file. Every test database
// is then loaded from this dump, which is much faster than migrating again.
function buildTemplate(): Promise<Blob> {
  template ??= (async () => {
    const pglite = new PGlite();
    try {
      const db = drizzle(pglite, { schema });
      await migrate(db, { migrationsFolder });
      await db
        .insert(schema.expenseGroups)
        .values(schema.EXPENSE_GROUPS_SEED)
        .onConflictDoNothing();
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
