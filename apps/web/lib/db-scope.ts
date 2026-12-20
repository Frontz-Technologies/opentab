import { AsyncLocalStorage } from "node:async_hooks";
import type { Db } from "@opentab/db";
import { currentTenant } from "@/lib/tenancy";

/** Set while the executor runs a command's handler: the nested-command check. */
export const commandScope = new AsyncLocalStorage<{ capability: string }>();

function assertOutsideCommand(): void {
  const scope = commandScope.getStore();
  if (scope) {
    throw new Error(
      `shared db used inside capability ${scope.capability}; pass ctx.db`,
    );
  }
  if (currentTenant()) {
    throw new Error(
      "shared db used inside a tenant scope; pass the db the scope gave you",
    );
  }
}

function guard<T extends object>(target: T): T {
  return new Proxy(target, {
    get(obj, prop) {
      assertOutsideCommand();
      const value: unknown = Reflect.get(obj, prop, obj);
      // Check again when called, and guard what comes back, so a function,
      // sub-object or builder captured outside a command still throws inside.
      if (typeof value === "function") {
        return (...args: unknown[]) => {
          assertOutsideCommand();
          return wrap(value.apply(obj, args));
        };
      }
      return wrap(value);
    },
  });
}

function wrap(value: unknown): unknown {
  return typeof value === "object" && value !== null ? guard(value) : value;
}

/**
 * In test and dev, wraps the shared db so any use inside a command or a
 * tenant scope throws: work must go through `ctx.db`, or a dry run, a
 * rollback and row-level security would miss it. Production gets the db unchanged.
 */
export function guardSharedDb<T extends Db>(db: T): T {
  if (process.env.NODE_ENV === "production") return db;
  return guard(db);
}
