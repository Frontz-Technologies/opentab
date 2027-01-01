import { sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { appDb } from "./pool";
import { commandScope } from "./db-guard";
import { store, type NestedFailure } from "./store";
import { createLogger } from "@/lib/logging";

const log = createLogger("tenancy");
let warnedNoSwitch = false;

type RoleProbe = {
  login: string;
  known: boolean;
  canCreate: boolean;
  can: boolean;
};

function warnOnce(probe: RoleProbe): void {
  if (warnedNoSwitch) return;
  warnedNoSwitch = true;
  const login = probe.login.replaceAll('"', '""');
  const grant = `GRANT opentab_app TO "${login}" WITH INHERIT FALSE, SET TRUE;`;
  const create =
    "CREATE ROLE opentab_app NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;";
  log.warn(
    "Tenant scopes run as the login itself: it cannot switch to opentab_app",
    {
      login: probe.login,
      sql: probe.known
        ? grant
        : probe.canCreate
          ? "Run db-sync (pnpm db:migrate): it creates the role opentab_app and lets this login switch to it."
          : `In this order: a superuser runs: ${create} Then run db-sync (pnpm db:migrate): it gives the role its table rights. Then a superuser runs: ${grant}`,
    },
  );
}

function readProbe(res: unknown): RoleProbe | undefined {
  const rows = Array.isArray(res) ? res : (res as { rows?: unknown[] })?.rows;
  const row = rows?.[0] as Partial<RoleProbe> | undefined;
  return row && typeof row.login === "string" ? (row as RoleProbe) : undefined;
}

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
export function inOrg<T>(
  identity: TenantIdentity,
  fn: (db: Db) => Promise<T>,
  options: InOrgOptions = {},
): Promise<T> {
  return run(identity.orgId, identity.userId ?? null, fn, options);
}

/**
 * Like `inOrg`, but sets only the user: for the lookups that run before the
 * organisation is known (session, role, consent). Row-level security then shows
 * the user their own memberships and the organisations they belong to, and no
 * organisation row of any other kind. Use `inOrg` once the organisation is known.
 */
export function inUser<T>(
  userId: string,
  fn: (db: Db) => Promise<T>,
  options: InOrgOptions = {},
): Promise<T> {
  return run(null, userId, fn, options);
}

/**
 * Like `inOrg` with neither setting, for tables that belong to no organisation:
 * only the role changes.
 */
export function inNoOrg<T>(
  fn: (db: Db) => Promise<T>,
  options: InOrgOptions = {},
): Promise<T> {
  return run(null, null, fn, options);
}

async function run<T>(
  orgId: string | null,
  userId: string | null,
  fn: (db: Db) => Promise<T>,
  options: InOrgOptions,
): Promise<T> {
  if (store.getStore()) throw new NestedTenantScopeError();
  // Outside any command scope: a `db: "none"` handler runs in one, and the
  // guarded pool would refuse its short `inOrg` work.
  return commandScope.exit(
    async () => await openScope(orgId, userId, fn, options),
  );
}

async function openScope<T>(
  orgId: string | null,
  userId: string | null,
  fn: (db: Db) => Promise<T>,
  { base = appDb, readOnly = false }: InOrgOptions,
): Promise<T> {
  return base.transaction(
    async (tx) => {
      const probe = readProbe(
        await tx.execute(
          sql`with me as (select session_user::text as login, to_regrole('opentab_app') is not null as known,
              coalesce((select rolsuper or rolcreaterole from pg_roles where rolname = session_user), false) as "canCreate",
              case when to_regrole('opentab_app') is not null then pg_has_role(session_user, 'opentab_app', 'SET') else false end as can)
            select me.login, me.known, me."canCreate", me.can,
              set_config('app.org_id', ${orgId ?? ""}, true) as org,
              set_config('app.user_id', ${userId ?? ""}, true) as usr,
              set_config('role', case when me.can then 'opentab_app' else current_user::text end, true) as role
            from me`,
        ),
      );
      if (probe && !probe.can) warnOnce(probe);
      const nested: NestedFailure = {};
      let out: T | undefined;
      let thrown: unknown;
      let threw = false;
      try {
        out = await store.run(
          {
            orgId,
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
