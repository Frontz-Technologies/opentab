import type { Db } from "@opentab/db";
import { guardSharedDb } from "@/lib/tenancy/db-guard";

/**
 * Mock of `@/lib/db`: the test db behind the production guard, so a shared-db use inside a
 * command fails. Use via `vi.mock("@/lib/db", ...sharedDbModule())`, then `setSharedDb(db)`.
 */
let current: Db | undefined;
let guarded: Db | undefined;

export function setSharedDb(db: unknown): void {
  current = db as Db;
  guarded = guardSharedDb(current);
}

// Auth takes `db` when it loads, before a test sets one: fail on first use.
const unset = new Proxy({} as Db, {
  get(_, key) {
    if (!guarded) throw new Error("setSharedDb was not called");
    return Reflect.get(guarded, key);
  },
});

export function sharedDbModule() {
  return {
    get db(): Db {
      return guarded ?? unset;
    },
  };
}

/** For code that opens tenant transactions: the same test db as the pool. */
export function sharedPoolModule() {
  return {
    get appDb(): Db {
      return sharedDbModule().db;
    },
  };
}

/** The pool of a test that mocks `@/lib/db` itself: the same db. */
export async function poolOfDbMock() {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
}
