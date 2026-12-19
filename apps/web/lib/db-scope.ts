import { AsyncLocalStorage } from "node:async_hooks";
import type { Db } from "@opentab/db";

/** Set while the executor runs a command's transaction. */
export const commandScope = new AsyncLocalStorage<{ capability: string }>();

/**
 * In test and dev, wraps the shared db so any use inside a command throws:
 * a command must write through `ctx.db`, or a dry run and a rollback would
 * miss the write. Production gets the db unchanged.
 */
export function guardSharedDb<T extends Db>(db: T): T {
  if (process.env.NODE_ENV === "production") return db;
  return new Proxy(db, {
    get(target, prop) {
      const scope = commandScope.getStore();
      if (scope) {
        throw new Error(
          `shared db used inside capability ${scope.capability}; pass ctx.db`,
        );
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
