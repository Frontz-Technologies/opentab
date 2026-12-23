import type { Db } from "@opentab/db";

/**
 * Wraps a db so each transaction it opens reports its calls, in order:
 * "lock" for an advisory lock, "execute" for other raw SQL, and the builder
 * name ("select", "insert", ...) for the rest. `afterLock` runs once the lock
 * statement has finished, so a test can hold a lock open.
 */
export function recordingDb(
  db: Db,
  afterLock?: () => Promise<void>,
): { db: Db; calls: string[] } {
  const calls: string[] = [];
  const track = (tx: Db): Db =>
    new Proxy(tx, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const isLock =
            prop === "execute" &&
            JSON.stringify(args[0]).includes("pg_advisory_xact_lock");
          calls.push(isLock ? "lock" : String(prop));
          const out = (value as (...a: unknown[]) => unknown).apply(
            target,
            args,
          );
          if (!isLock || !afterLock) return out;
          return (out as Promise<unknown>).then(async (rows) => {
            await afterLock();
            return rows;
          });
        };
      },
    });
  const wrapped = new Proxy(db, {
    get(target, prop) {
      if (prop === "transaction") {
        return (cb: (tx: Db) => Promise<unknown>, cfg: never) =>
          target.transaction((tx) => cb(track(tx as unknown as Db)), cfg);
      }
      return Reflect.get(target, prop, target) as unknown;
    },
  });
  return { db: wrapped, calls };
}
