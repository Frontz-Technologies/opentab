/**
 * The rights script on a real PostgreSQL, through postgres.js (what db-sync uses). Runs only
 * when TENANCY_PG=1 and DATABASE_URL names a database owned by a superuser; CI runs it in the
 * "Real Postgres tests" step. It works in a database of its own, so the shared one is not
 * touched, and logs in as members of the real roles.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@opentab/db";
import {
  runMigrations,
  syncAccess,
} from "../../../../packages/db/scripts/migrate.mjs";

type Sql = ReturnType<typeof createDb>["$client"];
const connect = (u: string): Sql => createDb(u, { max: 1 }).$client;
const enabled = process.env.TENANCY_PG === "1";
const id = randomUUID().slice(0, 8).replace(/-/g, "");
const DB = `access_pg_${id}`;
const APP_LOGIN = `access_pg_app_${id}`;
const SYS_LOGIN = `access_pg_sys_${id}`;
const MID = `access_pg_mid_${id}`;
const NC_DB = `access_pg_nc_${id}`;
const NC_OWNER = `access_pg_nc_owner_${id}`;
const OTHER = `access_pg_other_${id}`;
const RACE_DB = `access_pg_race_${id}`;
const PASSWORD = "access-pg-test";

// In CI a skipped file would hide a dropped TENANCY_PG: fail instead.
it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("access.mjs on PostgreSQL", () => {
  let admin: Sql;
  let owner: Sql;
  const clients: Sql[] = [];
  const warnings: string[] = [];
  const url = (db: string, user?: string) => {
    const u = new URL(process.env.DATABASE_URL!);
    u.pathname = `/${db}`;
    if (user) {
      u.username = user;
      u.password = PASSWORD;
    }
    return u.toString();
  };
  const login = (user: string) => {
    const c = connect(url(DB, user));
    clients.push(c);
    return c;
  };
  const sync = () => syncAccess(owner, (m: string) => warnings.push(m));
  const code = (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: { code?: string }) => e.code,
    );

  beforeAll(async () => {
    admin = connect(process.env.DATABASE_URL!);
    await admin.unsafe(`create database ${DB}`);
    const errors: string[] = [];
    // The same entry point db-sync runs: migrations, then applyAccess.
    expect(
      await runMigrations(url(DB), {
        stderr: { write: (s: string) => errors.push(s) > 0 } as never,
      }),
    ).toBe(0);
    expect(errors).toEqual([]);
    owner = connect(url(DB));
    await admin.unsafe(
      `create role ${APP_LOGIN} login in role opentab_app password '${PASSWORD}'`,
    );
    await admin.unsafe(
      // As docs/self-hosting.md describes the worker login: BYPASSRLS on the login itself,
      // because membership in opentab_system does not pass it on.
      `create role ${SYS_LOGIN} login bypassrls in role opentab_system password '${PASSWORD}'`,
    );
    await admin.unsafe(`create role ${MID}`);
  });

  afterAll(async () => {
    for (const c of clients) await c.end({ timeout: 5 });
    await owner?.end({ timeout: 5 });
    await admin?.unsafe(`drop database if exists ${DB} with (force)`);
    await admin?.unsafe(`drop database if exists ${NC_DB} with (force)`);
    await admin?.unsafe(`drop database if exists ${RACE_DB} with (force)`);
    for (const r of [APP_LOGIN, SYS_LOGIN, MID, NC_OWNER, OTHER]) {
      await admin?.unsafe(`drop role if exists ${r}`);
    }
    await admin?.end({ timeout: 5 });
  });

  it("runs on PostgreSQL 16 or newer", async () => {
    const [{ v }] =
      await admin`select current_setting('server_version_num')::int as v`;
    expect(v).toBeGreaterThanOrEqual(160000);
  });

  const NO_ORG = "00000000-0000-4000-8000-000000000000";

  function inScope<T>(client: Sql, text: string): Promise<T> {
    return client.begin(async (tx) => {
      await tx`select set_config('app.org_id', ${NO_ORG}, true)`;
      return tx.unsafe(text);
    }) as Promise<T>;
  }

  it("gives opentab_app its rights and opentab_system only its columns", async () => {
    const app = login(APP_LOGIN);
    await inScope(app, "select 1 from contact limit 1");
    expect(await code(app.unsafe("select 1 from contact limit 1"))).toBeOneOf([
      "42704",
      "22P02",
    ]);
    expect(
      await code(app.unsafe("insert into expense_group default values")),
    ).toBe("42501");
    const sys = login(SYS_LOGIN);
    await sys.unsafe("select org_id, enabled from mailbox_account limit 1");
    expect(
      await code(sys.unsafe("select * from mailbox_account limit 1")),
    ).toBe("42501");
    expect(await code(sys.unsafe("select 1 from contact limit 1"))).toBe(
      "42501",
    );
  });

  it("fails outside a scope for opentab_app, not for the owner or a login that skips row-level security", async () => {
    const app = login(APP_LOGIN);
    for (const text of [
      "select org_id from mailbox_account",
      "select id from organisation",
      "select org_id from org_membership",
      "update mailbox_account set enabled = enabled",
    ]) {
      expect(await code(app.unsafe(text)), text).toBeOneOf(["42704", "22P02"]);
    }
    await owner.unsafe("select org_id from mailbox_account");
    await owner.unsafe("select id from organisation");
    const sys = login(SYS_LOGIN);
    await sys.unsafe("select org_id, enabled from mailbox_account");
  });

  it("lets opentab_system, and nobody else, switch to opentab_backup, which only reads", async () => {
    const app = login(APP_LOGIN);
    for (const q of [
      "set role opentab_backup",
      "select set_config('role', 'opentab_backup', false)",
    ]) {
      expect(await code(app.unsafe(q)), q).toBe("42501");
    }
    const sys = login(SYS_LOGIN);
    expect(await code(sys.unsafe("select 1 from contact limit 1"))).toBe(
      "42501",
    );
    await sys.unsafe("set role opentab_backup");
    await sys.unsafe("set row_security = off");
    await sys.unsafe("select 1 from contact limit 1");
    await sys.unsafe(
      "select last_value from drizzle.__drizzle_migrations_id_seq",
    );
    for (const q of [
      "delete from contact",
      "create table backup_made_this (id int)",
      "select 1 from pg_authid limit 1",
    ]) {
      expect(await code(sys.unsafe(q)), q).toBe("42501");
    }
  });

  it("makes a dump fail, not look empty, without BYPASSRLS, and db-sync repairs it", async () => {
    await owner.unsafe("alter role opentab_backup nobypassrls");
    const sys = login(SYS_LOGIN);
    await sys.unsafe("set role opentab_backup");
    await sys.unsafe("set row_security = off");
    expect(await code(sys.unsafe("select 1 from contact limit 1"))).toBe(
      "42501",
    );
    await sync();
    const [{ ok }] =
      await owner`select rolbypassrls as ok from pg_roles where rolname = 'opentab_backup'`;
    expect(ok).toBe(true);
  });

  it("keeps audit_event append-only for a login of opentab_app", async () => {
    const [org] =
      await owner`insert into organisation (name, slug, default_currency, country_code, time_zone)
      values ('Audit', ${`audit-${id}`}, 'EUR', 'CH', 'UTC') returning id`;
    const orgId = org.id as string;
    const app = login(APP_LOGIN);
    const inOrg = <T>(fn: (tx: Sql) => Promise<T>) =>
      app.begin(async (tx) => {
        await tx`select set_config('app.org_id', ${orgId}, true)`;
        return fn(tx as unknown as Sql);
      }) as Promise<T>;
    await inOrg((tx) =>
      tx.unsafe(`insert into audit_event (org_id, actor_kind, channel, capability, entity, outcome)
        values ('${orgId}', 'agent', 'agent', 'create_contact', 'contact', 'ok')`),
    );
    const rows = await inOrg((tx) => tx.unsafe("select id from audit_event"));
    expect(rows).toHaveLength(1);
    for (const text of [
      "update audit_event set outcome = 'x'",
      "delete from audit_event",
      "truncate audit_event",
    ]) {
      expect(await code(inOrg((tx) => tx.unsafe(text))), text).toBe("42501");
    }
    expect((await owner`select count(*)::int as n from audit_event`)[0].n).toBe(
      1,
    );
  });

  it("lets opentab_system purge idempotency keys by age and never read an answer", async () => {
    const [org] =
      await owner`insert into organisation (name, slug, default_currency, country_code, time_zone)
      values ('Keys', ${`keys-${id}`}, 'EUR', 'CH', 'UTC') returning id`;
    const [user] = await owner`insert into "user" (id, email, name)
      values (${`u-${id}`}, ${`u-${id}@example.test`}, 'U') returning id`;
    await owner`insert into idempotency_key (org_id, user_id, key, capability, input_hash, response, created_at)
      values (${org.id}, ${user.id}, 'old', 'c', 'h', '{"a":1}'::jsonb, now() - interval '24 hours 1 minute'),
             (${org.id}, ${user.id}, 'young', 'c', 'h', '{"a":1}'::jsonb, now() - interval '23 hours 59 minutes')`;
    const sys = login(SYS_LOGIN);
    expect(await code(sys.unsafe("select response from idempotency_key"))).toBe(
      "42501",
    );
    expect(await code(sys.unsafe("select * from audit_event"))).toBe("42501");
    // The sweep runs on the login itself, as the worker does: no role switch.
    const deleted = await sys.unsafe(
      "delete from idempotency_key where created_at < now() - interval '24 hours' returning created_at",
    );
    expect(deleted).toHaveLength(1);
    const left =
      await owner`select key from idempotency_key where user_id = ${user.id}`;
    expect(left.map((r) => r.key)).toEqual(["young"]);
  });

  it("is a no-op the second time", async () => {
    await sync();
    await sync();
    expect(warnings).toEqual([]);
  });

  it("repairs a revoked right, a wide right and one granted by a third role", async () => {
    const app = login(APP_LOGIN);
    const sys = login(SYS_LOGIN);
    await owner.unsafe("revoke select on contact from opentab_app");
    expect(await code(inScope(app, "select 1 from contact limit 1"))).toBe(
      "42501",
    );
    await owner.unsafe(`grant select on contact to ${MID} with grant option`);
    await owner.unsafe(
      `set role ${MID}; grant select on contact to opentab_system; reset role`,
    );
    await owner.unsafe("grant select on contact to public");
    await sync();
    await inScope(app, "select 1 from contact limit 1");
    expect(await code(sys.unsafe("select 1 from contact limit 1"))).toBe(
      "42501",
    );
    const [{ n }] =
      await owner`select count(*)::int as n from pg_class c, aclexplode(c.relacl) a
      where c.oid = 'public.contact'::regclass and (a.grantee = 0 or a.grantee = 'opentab_system'::regrole)`;
    expect(n).toBe(0);
  });

  // An owner that may not create roles, and a table of another role in public: db-sync warns with
  // the SQL and starts (exit 0), or stops with the SQL (exit 1). No raw database error either way.
  describe("owner without CREATEROLE", () => {
    const run = async () => {
      const out: string[] = [];
      const code = await runMigrations(url(NC_DB, NC_OWNER), {
        stderr: { write: (s: string) => out.push(s) > 0 } as never,
      });
      return { code, out: out.join("") };
    };
    beforeAll(async () => {
      await admin.unsafe(
        `create role ${NC_OWNER} login nosuperuser nocreaterole password '${PASSWORD}'`,
      );
      await admin.unsafe(`create role ${OTHER}`);
      await admin.unsafe(`create database ${NC_DB} owner ${NC_OWNER}`);
      const inDb = connect(url(NC_DB));
      await inDb.unsafe(
        `create table public.theirs (id int); alter table public.theirs owner to ${OTHER}`,
      );
      await inDb.end({ timeout: 5 });
    });

    it("starts with a warning that names the table and the GRANT", async () => {
      const { code, out } = await run();
      expect(code).toBe(0);
      expect(out).toContain(
        `Run as ${OTHER}:\nGRANT SELECT ON TABLE public.theirs TO "opentab_app";`,
      );
      expect(out).not.toMatch(/permission denied for/);
    });

    it("stops with the SQL for a PUBLIC right it cannot remove", async () => {
      const inDb = connect(url(NC_DB));
      await inDb.unsafe("grant select on public.theirs to public");
      await inDb.end({ timeout: 5 });
      const { code, out } = await run();
      expect(code).toBe(1);
      expect(out).toContain(
        `Run as ${OTHER}:\nREVOKE SELECT ON TABLE public.theirs FROM PUBLIC`,
      );
      expect(out).not.toMatch(/permission denied for/);
    });
  });

  describe("migration lock", () => {
    const LOCK_DB = `access_pg_lock_${id}`;
    const IDLE_DB = `access_pg_idle_${id}`;
    const stderrTo = (out: string[]) =>
      ({ write: (s: string) => out.push(s) > 0 }) as never;
    const lockCount = async () => {
      const [{ n }] = await admin`
        select count(*)::int as n from pg_locks
        where locktype = 'advisory' and objid = 924000
          and database = (select oid from pg_database where datname = ${LOCK_DB})`;
      return n as number;
    };
    beforeAll(async () => {
      await admin.unsafe(`create database ${LOCK_DB}`);
      await admin.unsafe(`create database ${IDLE_DB}`);
    });
    afterAll(async () => {
      await admin.unsafe(`drop database if exists ${LOCK_DB} with (force)`);
      await admin.unsafe(`drop database if exists ${IDLE_DB} with (force)`);
    });

    it("exits 1 with a message while another db-sync holds the lock, and is free after a kill", async () => {
      const holder = connect(url(LOCK_DB));
      const conn = await holder.reserve();
      await conn.unsafe("begin");
      await conn.unsafe("select pg_advisory_xact_lock(924000)");
      const out: string[] = [];
      expect(
        await runMigrations(url(LOCK_DB), {
          stderr: stderrTo(out),
          lockWaitMs: 500,
        }),
      ).toBe(1);
      expect(out.join("")).toContain("another db-sync is running");
      expect(await lockCount()).toBe(1);
      await admin.unsafe(
        `select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and objid = 924000 and granted`,
      );
      await holder.end({ timeout: 1 }).catch(() => {});
      out.length = 0;
      expect(await runMigrations(url(LOCK_DB), { stderr: stderrTo(out) })).toBe(
        0,
      );
      expect(out).toEqual([]);
      expect(await lockCount()).toBe(0);
    });

    it("keeps the lock holder alive through the run when the server has an idle-in-transaction timeout", async () => {
      await admin.unsafe(
        `alter database ${IDLE_DB} set idle_in_transaction_session_timeout = '200ms'`,
      );
      const out: string[] = [];
      expect(await runMigrations(url(IDLE_DB), { stderr: stderrTo(out) })).toBe(
        0,
      );
      expect(out).toEqual([]);
    });
  });

  it("lets two db-syncs run at once on an empty database", async () => {
    await admin.unsafe(`create database ${RACE_DB}`);
    const out: string[] = [];
    const stderr = { write: (s: string) => out.push(s) > 0 } as never;
    const codes = await Promise.all([
      runMigrations(url(RACE_DB), { stderr }),
      runMigrations(url(RACE_DB), { stderr }),
    ]);
    expect(codes).toEqual([0, 0]);
    expect(out).toEqual([]);
  });
});
