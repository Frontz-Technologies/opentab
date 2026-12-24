import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import {
  createTestDb,
  grantAccess,
  type TestDatabase,
} from "@opentab/db/test-utils";

let db: TestDatabase;
let teardown: () => Promise<void>;

async function q<T>(text: string): Promise<T[]> {
  return (await db.execute(sql.raw(text))).rows as T[];
}

const GLOBAL_TABLES: Record<string, string> = {
  user: "auth",
  session: "auth",
  account: "auth",
  verification: "auth",
  jwks: "auth",
  oauth_access_token: "oauth",
  oauth_client: "oauth",
  oauth_client_assertion: "oauth",
  oauth_client_resource: "oauth",
  oauth_consent: "oauth",
  oauth_refresh_token: "oauth",
  oauth_resource: "oauth",
  user_preferences: "scoped by user, not org",
  expense_group: "system reference rows",
  fx_rate_cache: "public exchange rates",
};

// Every column opentab_system may read, as "table.column", one group per sweep
// (see packages/db/scripts/access.mjs).
const SYSTEM_SELECT = [
  // myDATA schedulers
  "country_integration_credential.org_id",
  "country_integration_credential.kind",
  "country_integration_credential.is_active",
  // mailbox tick
  "mailbox_account.id",
  "mailbox_account.org_id",
  "mailbox_account.enabled",
  "mailbox_account.updated_at",
  "connector_sync_state.org_id",
  "connector_sync_state.connector",
  "connector_sync_state.last_started_at",
  "connector_sync_state.last_error",
  // outbox drain
  "job_outbox.id",
  "job_outbox.org_id",
  "job_outbox.queue",
  "job_outbox.payload",
  "job_outbox.attempts",
  "job_outbox.next_attempt_at",
  "job_outbox.last_error",
  "job_outbox.failed_at",
  "job_outbox.created_at",
  // expire packages
  "accountant_package.id",
  "accountant_package.org_id",
  "accountant_package.status",
  "accountant_package.expires_at",
  "accountant_package.file_path",
  // document PDF fetch and old mailbox files
  "inbound_document.org_id",
  "inbound_document.source",
  "inbound_document.status",
  "inbound_document.file_path",
  "inbound_document.pdf_state",
  "inbound_document.pdf_next_attempt_at",
  "inbound_document.ignore_reason",
  "inbound_document.amount",
  "inbound_document.created_at",
  "inbound_document.updated_at",
  // purge of old idempotency keys: the age only, never an answer
  "idempotency_key.created_at",
];
const SYSTEM_WRITE: Record<string, string[]> = {
  idempotency_key: ["DELETE"],
  job_outbox: ["DELETE", "UPDATE"],
};

const TABLES_SQL = `select table_name from information_schema.tables
  where table_schema = 'public' and table_type = 'BASE TABLE'`;
async function tableNames(): Promise<string[]> {
  const rows = await q<{ table_name: string }>(TABLES_SQL);
  return rows.map((r) => r.table_name);
}

async function orgTableNames(): Promise<string[]> {
  const rows = await q<{ table_name: string }>(
    `select distinct table_name from information_schema.columns
     where table_schema = 'public' and column_name = 'org_id'`,
  );
  return rows.map((r) => r.table_name);
}

/** Org tables missing RLS, the org_isolation policy or an index led by org_id. */
async function orgTablesMissingPolicy(): Promise<string[]> {
  const rows = await q<{ table_name: string }>(
    `select tables.table_name from information_schema.tables tables
     where tables.table_schema = 'public' and tables.table_type = 'BASE TABLE'
       and exists (select 1 from information_schema.columns c
                   where c.table_schema = 'public' and c.table_name = tables.table_name and c.column_name = 'org_id')
       and not (
         exists (select 1 from pg_class cl join pg_namespace n on n.oid = cl.relnamespace
                 where n.nspname = 'public' and cl.relname = tables.table_name and cl.relrowsecurity)
         and exists (select 1 from pg_policies p
                 where p.schemaname = 'public' and p.tablename = tables.table_name
                   and p.policyname = 'org_isolation' and p.cmd = 'ALL'
                   and p.qual like '%current_setting(''app.org_id''%'
                   and p.with_check like '%current_setting(''app.org_id''%')
         and exists (select 1 from pg_index i
                 join pg_class t2 on t2.oid = i.indrelid
                 join pg_attribute a on a.attrelid = t2.oid and a.attnum = i.indkey[0]
                 join pg_namespace n2 on n2.oid = t2.relnamespace
                 where n2.nspname = 'public' and t2.relname = tables.table_name and a.attname = 'org_id')
       )
     order by 1`,
  );
  return rows.map((r) => r.table_name);
}

// Customer data: the organisation, every table with an org_id column, and every table that
// points by foreign key at one of those, directly or through another such table.
const TENANT_TABLES = `
  with recursive tenant(oid) as (
    select c.oid from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
      and (c.relname = 'organisation'
        or exists (select 1 from pg_attribute a
                   where a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped))
    union
    select k.conrelid from pg_constraint k join tenant t on t.oid = k.confrelid
    where k.contype = 'f'
  )
  select c.oid, c.relname::text as name, c.relrowsecurity as rls from tenant join pg_class c on c.oid = tenant.oid`;

async function tablesWithoutPolicy(): Promise<string[]> {
  const rows = await q<{ name: string }>(
    `select name from (${TENANT_TABLES}) t
     where not rls or not exists (select 1 from pg_policy p where p.polrelid = t.oid)
     order by 1`,
  );
  return rows.map((r) => r.name);
}

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});

afterAll(async () => {
  await teardown();
});

describe("row-level security coverage", () => {
  it("every org table has RLS, the org_isolation policy and an org_id index", async () => {
    expect(await orgTablesMissingPolicy()).toEqual([]);
  });

  it("the checker reports an org table without a policy", async () => {
    await db.execute(sql.raw("create table tmp_x (org_id uuid)"));
    try {
      expect(await orgTablesMissingPolicy()).toEqual(["tmp_x"]);
    } finally {
      await db.execute(sql.raw("drop table tmp_x"));
    }
  });

  it("organisation has RLS and a policy using app.user_id", async () => {
    const [rls] = await q<{ on: boolean }>(
      `select cl.relrowsecurity as on from pg_class cl join pg_namespace n on n.oid = cl.relnamespace
       where n.nspname = 'public' and cl.relname = 'organisation'`,
    );
    expect(rls?.on).toBe(true);
    const policies = await q<{ qual: string }>(
      `select qual from pg_policies where schemaname = 'public' and tablename = 'organisation'`,
    );
    expect(policies.some((p) => p.qual.includes("app.user_id"))).toBe(true);
  });

  it("every other table is listed as global or has a policy", async () => {
    const org = new Set(await orgTableNames());
    const unlisted = (await tableNames())
      .filter((t) => !org.has(t) && t !== "organisation")
      .filter((t) => !(t in GLOBAL_TABLES));
    const bare = (await tablesWithoutPolicy()).filter((t) =>
      unlisted.includes(t),
    );
    expect(bare, `scope or list: ${bare.join(", ")}`).toEqual([]);
  });

  it("every table that points at organisation data has row-level security and a policy", async () => {
    const [{ n }] = await q<{ n: number }>(
      `select count(*)::int as n from (${TENANT_TABLES}) t`,
    );
    expect(n).toBeGreaterThan(25);
    expect(await tablesWithoutPolicy()).toEqual([]);
  });

  it("the checker reports a table that points at an org table and has no policy", async () => {
    await db.execute(
      sql.raw("create table tmp_line (parent_id uuid references contact(id))"),
    );
    try {
      expect(await tablesWithoutPolicy()).toEqual(["tmp_line"]);
    } finally {
      await db.execute(sql.raw("drop table tmp_line"));
    }
  });

  it("listed tables still exist", async () => {
    const tables = new Set(await tableNames());
    for (const t of Object.keys(GLOBAL_TABLES)) {
      expect(tables.has(t), `stale entry: ${t}`).toBe(true);
    }
  });

  it("opentab_app cannot bypass RLS, cannot log in and owns no table", async () => {
    const [role] = await q<Record<string, boolean>>(
      `select rolbypassrls, rolsuper, rolcanlogin from pg_roles where rolname = 'opentab_app'`,
    );
    expect(role).toEqual({
      rolbypassrls: false,
      rolsuper: false,
      rolcanlogin: false,
    });
    const [owned] = await q<{ n: number }>(
      `select count(*)::int as n from pg_tables where schemaname = 'public' and tableowner = 'opentab_app'`,
    );
    expect(owned?.n).toBe(0);
  });

  it("opentab_app cannot write reference rows", async () => {
    const priv = async (p: string) =>
      (
        await q<{ ok: boolean }>(
          `select has_table_privilege('opentab_app', 'expense_group', '${p}') as ok`,
        )
      )[0]?.ok;
    expect(await priv("SELECT")).toBe(true);
    for (const p of ["INSERT", "UPDATE", "DELETE"]) {
      expect(await priv(p), p).toBe(false);
    }
  });

  it("opentab_system bypasses RLS and cannot log in", async () => {
    const [role] = await q<Record<string, boolean>>(
      `select rolbypassrls, rolcanlogin from pg_roles where rolname = 'opentab_system'`,
    );
    expect(role).toEqual({ rolbypassrls: true, rolcanlogin: false });
  });

  it("opentab_system reads only the sweep columns", async () => {
    const rows = await q<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
       where table_schema = 'public'
         and has_column_privilege('opentab_system', table_name, column_name, 'SELECT')`,
    );
    expect(rows.map((r) => `${r.table_name}.${r.column_name}`).sort()).toEqual(
      [...SYSTEM_SELECT].sort(),
    );
  });

  it("opentab_system writes only where a sweep needs it", async () => {
    const granted: Record<string, string[]> = {};
    for (const t of await tableNames()) {
      const [p] = await q<{ ins: boolean; upd: boolean; del: boolean }>(
        `select has_table_privilege('opentab_system', '${t}', 'INSERT') as ins,
                has_any_column_privilege('opentab_system', '${t}', 'UPDATE') as upd,
                has_table_privilege('opentab_system', '${t}', 'DELETE') as del`,
      );
      const privs = [
        p.ins && "INSERT",
        p.upd && "UPDATE",
        p.del && "DELETE",
      ].filter(Boolean) as string[];
      if (privs.length) granted[t] = privs.sort();
    }
    expect(granted).toEqual(SYSTEM_WRITE);
  });

  it("the share lookup returns ids only and only the app role may call it", async () => {
    const [fn] = await q<{
      prosecdef: boolean;
      proconfig: string[];
      names: string[];
      app: boolean;
      system: boolean;
    }>(
      `select prosecdef, proconfig, proargnames as names,
              has_function_privilege('opentab_app', oid, 'EXECUTE') as app,
              has_function_privilege('opentab_system', oid, 'EXECUTE') as system
       from pg_proc where proname = 'resolve_share_package'`,
    );
    expect(fn.prosecdef).toBe(true);
    expect(fn.proconfig.some((c) => c.startsWith("search_path="))).toBe(true);
    expect(fn.names).toEqual(["p_token_hash", "package_id", "package_org_id"]);
    expect(fn.app).toBe(true);
    expect(fn.system).toBe(false);
  });

  it("the checker reports an org table with a policy but no org_id index", async () => {
    await db.execute(sql.raw("create table tmp_noidx (org_id uuid)"));
    try {
      await db.execute(
        sql.raw("alter table tmp_noidx enable row level security"),
      );
      await db.execute(
        sql.raw(`create policy org_isolation on tmp_noidx for all
         using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
         with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid)`),
      );
      expect(await orgTablesMissingPolicy()).toEqual(["tmp_noidx"]);
    } finally {
      await db.execute(sql.raw("drop table tmp_noidx"));
    }
  });

  it("the checker reports an org table with policy and index but RLS disabled", async () => {
    await db.execute(sql.raw("create table tmp_norls (org_id uuid)"));
    try {
      await db.execute(sql.raw("create index on tmp_norls (org_id)"));
      await db.execute(
        sql.raw(`create policy org_isolation on tmp_norls for all
         using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
         with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid)`),
      );
      expect(await orgTablesMissingPolicy()).toEqual(["tmp_norls"]);
    } finally {
      await db.execute(sql.raw("drop table tmp_norls"));
    }
  });

  it("applyAccess resets roles that exist with wrong flags", async () => {
    await db.execute(sql.raw("alter role opentab_app login bypassrls"));
    await db.execute(sql.raw("alter role opentab_system login nobypassrls"));
    await grantAccess(db);
    const rows = await q<Record<string, unknown>>(
      "select rolname, rolbypassrls, rolsuper, rolcanlogin from pg_roles where rolname in ('opentab_app','opentab_system') order by 1",
    );
    expect(rows).toEqual([
      {
        rolname: "opentab_app",
        rolbypassrls: false,
        rolsuper: false,
        rolcanlogin: true,
      },
      {
        rolname: "opentab_system",
        rolbypassrls: true,
        rolsuper: false,
        rolcanlogin: true,
      },
    ]);
  });
});
