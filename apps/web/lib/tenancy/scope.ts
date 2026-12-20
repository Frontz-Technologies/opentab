import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import type { Db } from "@opentab/db";

export type TenantIdentity = { orgId: string; userId?: string | null };

/** The open tenant transaction of the current async call chain. */
export type ActiveTenant = { orgId: string; userId: string | null; db: Db };

const store = new AsyncLocalStorage<ActiveTenant>();

export class NestedTenantScopeError extends Error {
  constructor() {
    super("A tenant scope is already open; use the db it gave you.");
    this.name = "NestedTenantScopeError";
  }
}

/** The open tenant scope, or undefined outside one. */
export function currentTenant(): ActiveTenant | undefined {
  return store.getStore();
}

export type InOrgOptions = {
  /** The pool the transaction opens on. */
  base: Db;
  readOnly?: boolean;
};

/**
 * Runs `fn` in one transaction whose `app.org_id` and `app.user_id` are set
 * with `set_config(..., true)`: the setting ends with the transaction, so a
 * pooled connection never carries it to the next request. Row-level security
 * reads these two settings. Never wrap a network call: keep the scope to one
 * unit of work.
 */
export async function inOrg<T>(
  identity: TenantIdentity,
  fn: (db: Db) => Promise<T>,
  { base, readOnly = false }: InOrgOptions,
): Promise<T> {
  if (store.getStore()) throw new NestedTenantScopeError();
  const userId = identity.userId ?? null;
  return base.transaction(
    async (tx) => {
      await tx.execute(
        sql`select set_config('app.org_id', ${identity.orgId}, true), set_config('app.user_id', ${userId ?? ""}, true)`,
      );
      return store.run({ orgId: identity.orgId, userId, db: tx }, () => fn(tx));
    },
    readOnly ? { accessMode: "read only" } : undefined,
  );
}
