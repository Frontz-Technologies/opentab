/**
 * The rights script on a real PostgreSQL, through postgres.js (what db-sync uses). Runs only
 * when TENANCY_PG=1 and DATABASE_URL names a database owned by a superuser; CI runs it in the
 * "Real Postgres tests" step. It works in a database of its own, so the shared one is not
 * touched, and logs in as members of the real roles.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@opentab/db";
import { runMigrations } from "../../../../packages/db/scripts/migrate.mjs";
import { applyAccess } from "../../../../packages/db/scripts/access.mjs";

type Sql = ReturnType<typeof createDb>["$client"];
const connect = (u: string): Sql => createDb(u, { max: 1 }).$client;
const enabled = process.env.TENANCY_PG === "1";
const id = randomUUID().slice(0, 8).replace(/-/g, "");
const DB = `access_pg_${id}`;
const APP_LOGIN = `access_pg_app_${id}`;
const SYS_LOGIN = `access_pg_sys_${id}`;
const MID = `access_pg_mid_${id}`;
const PASSWORD = "access-pg-test";

// In CI a skipped file would hide a dropped TENANCY_PG: fail instead.
it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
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
  const sync = () =>
    owner.begin((tx) =>
      applyAccess((text: string) => tx.unsafe(text), {
        warn: (m: string) => warnings.push(m),
      }),
    );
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
      `create role ${SYS_LOGIN} login in role opentab_system password '${PASSWORD}'`,
    );
    await admin.unsafe(`create role ${MID}`);
  });

  afterAll(async () => {
    for (const c of clients) await c.end({ timeout: 5 });
    await owner?.end({ timeout: 5 });
    await admin?.unsafe(`drop database if exists ${DB} with (force)`);
    for (const r of [APP_LOGIN, SYS_LOGIN, MID]) {
      await admin?.unsafe(`drop role if exists ${r}`);
    }
    await admin?.end({ timeout: 5 });
  });

  it("runs on PostgreSQL 16 or newer", async () => {
    const [{ v }] =
      await admin`select current_setting('server_version_num')::int as v`;
    expect(v).toBeGreaterThanOrEqual(160000);
  });

  it("gives opentab_app its rights and opentab_system only its columns", async () => {
    const app = login(APP_LOGIN);
    await app.unsafe("select 1 from contact limit 1");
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

  it("is a no-op the second time", async () => {
    await sync();
    await sync();
    expect(warnings).toEqual([]);
  });

  it("repairs a revoked right, a wide right and one granted by a third role", async () => {
    const app = login(APP_LOGIN);
    const sys = login(SYS_LOGIN);
    await owner.unsafe("revoke select on contact from opentab_app");
    expect(await code(app.unsafe("select 1 from contact limit 1"))).toBe(
      "42501",
    );
    await owner.unsafe(`grant select on contact to ${MID} with grant option`);
    await owner.unsafe(
      `set role ${MID}; grant select on contact to opentab_system; reset role`,
    );
    await owner.unsafe("grant select on contact to public");
    await sync();
    await app.unsafe("select 1 from contact limit 1");
    expect(await code(sys.unsafe("select 1 from contact limit 1"))).toBe(
      "42501",
    );
    const [{ n }] =
      await owner`select count(*)::int as n from pg_class c, aclexplode(c.relacl) a
      where c.oid = 'public.contact'::regclass and (a.grantee = 0 or a.grantee = 'opentab_system'::regrole)`;
    expect(n).toBe(0);
  });
});
