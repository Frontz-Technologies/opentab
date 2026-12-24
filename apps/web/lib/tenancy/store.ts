import { AsyncLocalStorage } from "node:async_hooks";
import type { Db } from "@opentab/db";

/** The first nested query that hit an SQL error; shared by every level. */
export type NestedFailure = {
  failure?: { capability: string; sqlState: string };
};

/** The open tenant transaction of the current async call chain. */
export type ActiveTenant = {
  /** Null in a user scope (`inUser`). */
  orgId: string | null;
  userId: string | null;
  db: Db;
  nested: NestedFailure;
  /** Nested queries of this level run one at a time: the tail of the line. */
  line: { tail: Promise<unknown> };
  /** The nested query this level belongs to; unset in the scope's own code. */
  within?: string;
};

export const store = new AsyncLocalStorage<ActiveTenant>();

/** The open tenant scope, or undefined outside one. */
export function currentTenant(): ActiveTenant | undefined {
  return store.getStore();
}

/** Throws inside a tenant scope: `what` is a network call that must run after the scope closed. */
export function assertOutsideTenantScope(what: string): void {
  if (currentTenant()) {
    throw new Error(`${what} must not run inside a tenant scope`);
  }
}

/** Runs `fn` with `tenant` as the open scope (a copy that shares its state). */
export function runInTenant<T>(tenant: ActiveTenant, fn: () => T): T {
  return store.run(tenant, fn);
}

/** Records a nested query's SQL error; the first one is kept. */
export function markNestedFailure(
  tenant: ActiveTenant,
  capability: string,
  sqlState: string,
) {
  tenant.nested.failure ??= { capability, sqlState };
}
