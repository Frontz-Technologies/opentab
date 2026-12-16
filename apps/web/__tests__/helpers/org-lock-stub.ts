import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Stand-in for `withOrgLock` on PGlite (one connection, no advisory lock): one
 * turn per organisation at a time, and a nested call for the organisation that
 * holds the turn runs at once, like the real re-entrant lock.
 */
export function serialReentrantLock() {
  const tails = new Map<string, Promise<unknown>>();
  const held = new AsyncLocalStorage<string>();
  return <T>(orgId: string, fn: () => Promise<T>): Promise<T> => {
    if (held.getStore() === orgId) return fn();
    const turn = () => held.run(orgId, fn);
    const run = (tails.get(orgId) ?? Promise.resolve()).then(turn, turn);
    tails.set(
      orgId,
      run.catch(() => undefined),
    );
    return run;
  };
}
