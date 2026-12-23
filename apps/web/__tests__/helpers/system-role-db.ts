import type { TestDatabase } from "@opentab/db/test-utils";

const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  typeof (v as { then?: unknown })?.then === "function";

/**
 * The test database seen as the system role: every statement a lookup runs is
 * executed as `opentab_system`, so a missing grant fails here and not in
 * production. The role is set for the statement only, so seeding as the owner
 * still works around it. Use it as `systemDb: () => systemRoleDb(db)`.
 */
export function systemRoleDb(db: TestDatabase): TestDatabase {
  // Straight on the client, so a test that spies on `db.execute` sees only its own calls.
  const exec = (sql: string) =>
    (
      db as unknown as { $client: { exec: (q: string) => Promise<unknown> } }
    ).$client.exec(sql);
  const asSystem = async <T>(run: () => PromiseLike<T> | T): Promise<T> => {
    await exec("set role opentab_system");
    try {
      return await run();
    } finally {
      await exec("reset role");
    }
  };
  const wrap = (target: object): object =>
    new Proxy(target, {
      get(obj, prop) {
        const value = Reflect.get(obj, prop, obj);
        if (prop === "then" && typeof value === "function") {
          // A query builder runs when awaited: that is where the role applies.
          return (res: never, rej: never) =>
            asSystem(
              () => new Promise((ok, no) => value.call(obj, ok, no)),
            ).then(res, rej);
        }
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (prop === "transaction") {
            return asSystem(() => value.apply(obj, args));
          }
          const out = value.apply(obj, args);
          return out && typeof out === "object" && isThenable(out)
            ? wrap(out)
            : out;
        };
      },
    });
  return wrap(db) as TestDatabase;
}
