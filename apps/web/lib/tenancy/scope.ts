import { sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { appDb } from "./pool";
import { commandScope } from "./db-guard";
import { store, type NestedFailure } from "./store";

export type TenantIdentity = { orgId: string; userId?: string | null };

export class NestedTenantScopeError extends Error {
  constructor() {
    super("A tenant scope is already open; use the db it gave you.");
    this.name = "NestedTenantScopeError";
  }
}

/** A nested query hit an SQL error: the whole scope rolls back. */
export class TenantScopeAbortedError extends Error {
  constructor(
    readonly capability: string,
    readonly sqlState: string,
  ) {
    super(`Nested query ${capability} failed (SQLSTATE ${sqlState}).`);
    this.name = "TenantScopeAbortedError";
  }
}

export type InOrgOptions = {
  /** The pool the transaction opens on; defaults to the app pool. */
  base?: Db;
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
  options: InOrgOptions = {},
): Promise<T> {
  if (store.getStore()) throw new NestedTenantScopeError();
  // Outside any command scope: a `db: "none"` handler runs in one, and the
  // guarded pool would refuse its short `inOrg` work.
  return commandScope.exit(async () => await openScope(identity, fn, options));
}

async function openScope<T>(
  identity: TenantIdentity,
  fn: (db: Db) => Promise<T>,
  { base = appDb, readOnly = false }: InOrgOptions,
): Promise<T> {
  const userId = identity.userId ?? null;
  return base.transaction(
    async (tx) => {
      await tx.execute(
        sql`select set_config('app.org_id', ${identity.orgId}, true), set_config('app.user_id', ${userId ?? ""}, true)`,
      );
      const nested: NestedFailure = {};
      let out: T | undefined;
      let thrown: unknown;
      let threw = false;
      try {
        out = await store.run(
          {
            orgId: identity.orgId,
            userId,
            db: tx,
            nested,
            line: { tail: Promise.resolve() },
          },
          () => fn(tx),
        );
      } catch (e) {
        thrown = e;
        threw = true;
      }
      // Checked on return and on throw (a dry run throws): the scope aborts.
      if (nested.failure) {
        throw new TenantScopeAbortedError(
          nested.failure.capability,
          nested.failure.sqlState,
        );
      }
      if (threw) throw thrown;
      return out as T;
    },
    readOnly ? { accessMode: "read only" } : undefined,
  );
}
