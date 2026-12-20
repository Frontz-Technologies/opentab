import { AsyncLocalStorage } from "node:async_hooks";
import type { Db } from "@opentab/db";

/** What the nested queries of one tenant scope share, across their copies. */
export type NestedState = {
  /** Nested queries run one at a time: the tail of the line. */
  tail: Promise<unknown>;
  /** The first nested query that hit an SQL error, if any. */
  failure?: { capability: string; sqlState: string };
};

/** The open tenant transaction of the current async call chain. */
export type ActiveTenant = {
  orgId: string;
  userId: string | null;
  db: Db;
  nested: NestedState;
  /** True while a nested query runs: queries it starts are already serial. */
  inNestedQuery?: boolean;
};

export const store = new AsyncLocalStorage<ActiveTenant>();

/** The open tenant scope, or undefined outside one. */
export function currentTenant(): ActiveTenant | undefined {
  return store.getStore();
}

/** Runs `fn` with `tenant` as the open scope (a copy that shares its state). */
export function runInTenant<T>(tenant: ActiveTenant, fn: () => T): T {
  return store.run(tenant, fn);
}
