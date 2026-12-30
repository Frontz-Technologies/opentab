import type { Db } from "@opentab/db";
import { guardSharedDb } from "@/lib/tenancy";

/**
 * The standard mock of `@/lib/db` for capability and area tests: the test db
 * behind the same guard as production code, so a helper that uses the shared
 * db inside a command fails its test.
 *
 *   vi.mock("@/lib/db", async () =>
 *     (await import("../helpers/shared-db-mock")).sharedDbModule());
 *   setSharedDb(db);
 */
let current: Db | undefined;
let guarded: Db | undefined;

export function setSharedDb(db: unknown): void {
  current = db as Db;
  guarded = guardSharedDb(current);
}

export function sharedDbModule() {
  return {
    get db(): Db {
      if (!guarded) throw new Error("setSharedDb was not called");
      return guarded;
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
