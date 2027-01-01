import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { newPGlite } from "../test-utils";
import { fuzzystrmatch } from "@electric-sql/pglite/contrib/fuzzystrmatch";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { applyAccess, unreadableRelations } from "../../scripts/access.mjs";
import { createTestDb, grantAccess } from "../test-utils";

type Db = Awaited<ReturnType<typeof createTestDb>>["db"];
let db: Db;
let teardown: () => Promise<void>;

beforeEach(async () => {
  ({ db, teardown } = await createTestDb());
});
afterEach(() => teardown());

const rows = async (text: string) =>
  (await db.execute(sql.raw(text))).rows as Record<string, unknown>[];
const run = async (text: string) => {
  await db.execute(sql.raw(text));
};
const can = async (role: string, priv: string, table: string) =>
  (
    await rows(
      `select has_table_privilege('${role}', 'public.${table}', '${priv}') as ok`,
    )
  )[0].ok;
const members = (role: string, member: string) =>
  rows(
    `select m.admin_option, m.inherit_option, m.set_option from pg_auth_members m
     join pg_roles r on r.oid = m.roleid join pg_roles g on g.oid = m.member
     where r.rolname = '${role}' and g.rolname = '${member}'`,
  );
const acls = () =>
  rows(
    "select relname, relacl::text from pg_class where relkind in ('r','S') and relnamespace = 'public'::regnamespace order by 1",
  );

describe("applyAccess: rights", () => {
  it("restores a revoked grant", async () => {
    await run("revoke select on contact from opentab_app");
    await grantAccess(db);
    expect(await can("opentab_app", "SELECT", "contact")).toBe(true);
  });

  it("removes a table right nobody lists", async () => {
    await run("grant insert on contact to opentab_system");
    await grantAccess(db);
    expect(await can("opentab_system", "INSERT", "contact")).toBe(false);
  });

  it("removes a column right nobody lists", async () => {
    await run("grant select (display_name) on contact to opentab_system");
    await grantAccess(db);
    const r = await rows(
      "select 1 from information_schema.column_privileges where grantee = 'opentab_system' and table_name = 'contact' and column_name = 'display_name'",
    );
    expect(r).toHaveLength(0);
  });

  it("keeps resolve_share_package to opentab_app", async () => {
    await run(
      "grant execute on function resolve_share_package(text) to public",
    );
    const warnings: string[] = [];
    await grantAccess(db, (m) => warnings.push(m));
    expect(warnings.join()).toMatch(
      /removed PUBLIC EXECUTE on public\.resolve_share_package[\s\S]*GRANT EXECUTE ON ROUTINE/,
    );
    const r = await rows(
      "select has_function_privilege('opentab_system', 'public.resolve_share_package(text)', 'EXECUTE') as sys, has_function_privilege('opentab_app', 'public.resolve_share_package(text)', 'EXECUTE') as app",
    );
    expect(r[0]).toEqual({ sys: false, app: true });
  });

  it("gives a new table its rights", async () => {
    await run("create table tmp_new (id int)");
    expect(await can("opentab_app", "SELECT", "tmp_new")).toBe(false);
    await grantAccess(db);
    for (const priv of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
      expect(await can("opentab_app", priv, "tmp_new")).toBe(true);
      expect(await can("opentab_system", priv, "tmp_new")).toBe(false);
    }
  });

  it("is a no-op the second time and warns about nothing", async () => {
    const warnings: string[] = [];
    await grantAccess(db, (m) => warnings.push(m));
    const before = await acls();
    await grantAccess(db, (m) => warnings.push(m));
    expect(await acls()).toEqual(before);
    expect(warnings).toEqual([]);
  });

  it("drops old default privileges", async () => {
    await run(
      "alter default privileges in schema public grant select on tables to opentab_app",
    );
    await grantAccess(db);
    const r = await rows(
      `select count(*)::int as n from pg_default_acl d, aclexplode(d.defaclacl) a
       join pg_roles g on g.oid = a.grantee where g.rolname = 'opentab_app'`,
    );
    expect(r[0].n).toBe(0);
    await run("create table tmp_new (id int)");
    expect(await can("opentab_app", "SELECT", "tmp_new")).toBe(false);
  });
});

describe("applyAccess: effective rights", () => {
  it("repairs a column right that PUBLIC gives to opentab_system", async () => {
    await run("grant select (display_name) on contact to public");
    await grantAccess(db, () => {});
    const r = await rows(
      "select 1 from information_schema.column_privileges where grantee = 'PUBLIC' and table_name = 'contact' and column_name = 'display_name'",
    );
    expect(r).toHaveLength(0);
  });
});

describe("applyAccess: roles", () => {
  it("resets a wrong flag and keeps login", async () => {
    await run("alter role opentab_app bypassrls login");
    await run("alter role opentab_system nobypassrls");
    await grantAccess(db);
    const r = await rows(
      "select rolname, rolbypassrls, rolcanlogin from pg_roles where rolname like 'opentab%' order by 1",
    );
    expect(r).toEqual([
      { rolname: "opentab_app", rolbypassrls: false, rolcanlogin: true },
      { rolname: "opentab_backup", rolbypassrls: true, rolcanlogin: false },
      { rolname: "opentab_system", rolbypassrls: true, rolcanlogin: false },
    ]);
  });

  it("removes a membership of one role in the other", async () => {
    await run("grant opentab_system to opentab_app");
    await grantAccess(db);
    expect(await members("opentab_system", "opentab_app")).toHaveLength(0);
  });

  it("removes a membership granted by another role", async () => {
    await run("create role other_grantor");
    await run("grant opentab_system to other_grantor with admin option");
    await run("grant opentab_system to opentab_app granted by other_grantor");
    expect(await members("opentab_system", "opentab_app")).toHaveLength(1);
    await grantAccess(db);
    expect(await members("opentab_system", "opentab_app")).toHaveLength(0);
  });

  it("removes a built-in membership and an admin-only one", async () => {
    await run("grant pg_read_all_data to opentab_app");
    await run(
      "grant opentab_system to opentab_app with admin option, inherit false, set false",
    );
    await grantAccess(db);
    expect(await members("pg_read_all_data", "opentab_app")).toHaveLength(0);
    expect(await members("opentab_system", "opentab_app")).toHaveLength(0);
  });

  it("leaves a login that is a member of opentab_app", async () => {
    await run("create role qa_login login in role opentab_app");
    await grantAccess(db);
    expect(await members("opentab_app", "qa_login")).toHaveLength(1);
  });
});

describe("applyAccess: opentab_backup", () => {
  const backupMembers = () =>
    rows(
      `select mem.rolname as member, m.admin_option as admin, m.inherit_option as inherit, m.set_option as set
       from pg_auth_members m join pg_roles r on r.oid = m.roleid join pg_roles mem on mem.oid = m.member
       where r.rolname = 'opentab_backup' order by 1`,
    );
  const system = {
    member: "opentab_system",
    admin: false,
    inherit: false,
    set: true,
  };

  it("is a member of nothing and has opentab_system as its only member, with SET only", async () => {
    expect(await backupMembers()).toEqual([system]);
    expect(
      await rows(
        "select 1 from pg_auth_members m join pg_roles g on g.oid = m.member where g.rolname = 'opentab_backup'",
      ),
    ).toEqual([]);
  });

  it("repairs a missing or wider membership of opentab_system", async () => {
    await run("revoke opentab_backup from opentab_system");
    await grantAccess(db);
    expect(await backupMembers()).toEqual([system]);
    await run("grant opentab_backup to opentab_system with inherit true");
    await grantAccess(db);
    expect(await backupMembers()).toEqual([system]);
  });

  it("removes every other way to reach it", async () => {
    await run("create role qa_reader login");
    await run("grant opentab_backup to qa_reader with set true");
    await run("grant opentab_backup to opentab_app");
    await run("grant pg_read_all_data to opentab_backup");
    await grantAccess(db);
    expect(await backupMembers()).toEqual([system]);
    expect(await members("pg_read_all_data", "opentab_backup")).toHaveLength(0);
  });

  it("holds read rights only", async () => {
    await run("grant insert on contact to opentab_backup");
    await run("grant update (display_name) on contact to opentab_backup");
    await grantAccess(db);
    expect(await can("opentab_backup", "INSERT", "contact")).toBe(false);
    expect(await can("opentab_backup", "SELECT", "contact")).toBe(true);
    expect(
      await rows(
        "select 1 from information_schema.column_privileges where grantee = 'opentab_backup' and privilege_type = 'UPDATE'",
      ),
    ).toEqual([]);
  });

  it("reads a schema and a table that this script manages nothing else of", async () => {
    await run("create schema other_app");
    await run("create table other_app.t (id int)");
    await run("create sequence other_app.s");
    await grantAccess(db);
    expect(await unreadableRelations(rows)).toEqual([]);
    expect(
      await rows(
        "select has_table_privilege('opentab_backup', 'other_app.t', 'SELECT') and has_schema_privilege('opentab_backup', 'other_app', 'USAGE') as ok",
      ),
    ).toEqual([{ ok: true }]);
  });
});

// A database whose owner is no superuser: it migrates, then applyAccess does what it may.
async function ownerDb(attrs: string, before = "") {
  const pglite = newPGlite();
  const d = drizzle(pglite);
  await pglite.exec(`create role dbowner login ${attrs}; grant all on schema public to dbowner;
    grant create on database template1 to dbowner; create role other_owner;
    grant create on schema public to other_owner`);
  if (before) await pglite.exec(before);
  await pglite.exec("set session authorization dbowner");
  await migrate(d, {
    migrationsFolder: join(import.meta.dirname, "..", "..", "migrations"),
  });
  return { pglite, d };
}

describe("applyAccess: owner without superuser", () => {
  it("starts with CREATEROLE, warns about opentab_system, still rights opentab_app", async () => {
    const { pglite, d } = await ownerDb("nosuperuser createrole");
    const warnings: string[] = [];
    await grantAccess(d as never, (m) => warnings.push(m));
    expect(warnings.join("\n")).toMatch(
      /opentab_system is missing[\s\S]*CREATE ROLE[\s\S]*self-hosting\.md#database-roles/,
    );
    const r = await pglite.query(
      "select has_table_privilege('opentab_app', 'public.contact', 'SELECT') as ok",
    );
    expect(r.rows).toEqual([{ ok: true }]);
    await pglite.close();
  });

  it("starts without CREATEROLE with a warning per role", async () => {
    const { pglite, d } = await ownerDb("nosuperuser nocreaterole");
    const warnings: string[] = [];
    await grantAccess(d as never, (m) => warnings.push(m));
    // One per missing role, and one that backups cannot switch to a role that is not there.
    expect(warnings).toHaveLength(4);
    const r = await pglite.query(
      "select count(*)::int as n from pg_class where relname = 'contact'",
    );
    expect(r.rows).toEqual([{ n: 1 }]);
    await pglite.close();
  });

  it.each([
    ["roles missing", ""],
    [
      "roles present",
      "create role opentab_app nologin; create role opentab_system nologin bypassrls;",
    ],
  ])(
    "only warns about another tool's table and plain function in public, %s",
    async (_n, roles) => {
      const { pglite, d } = await ownerDb(
        "nosuperuser createrole",
        `${roles} set role other_owner; create table theirs (id int); create function plain() returns int language sql as 'select 1'; reset role`,
      );
      const warnings: string[] = [];
      await grantAccess(d as never, (m) => warnings.push(m));
      const all = warnings.join("\n");
      expect(all).toMatch(
        roles
          ? /Run as other_owner:\nGRANT SELECT ON TABLE public\.theirs TO "opentab_app";/
          : /is missing/,
      );
      expect(all).not.toMatch(/plain/);
      const r = await pglite.query(
        "select has_function_privilege('public', 'plain()', 'EXECUTE') as ok",
      );
      expect(r.rows).toEqual([{ ok: true }]);
      await pglite.close();
    },
  );

  it("throws, with the SQL, when a wrong membership cannot be removed", async () => {
    const { pglite, d } = await ownerDb(
      "nosuperuser createrole",
      "create role opentab_app nologin; grant pg_read_all_data to opentab_app",
    );
    await expect(grantAccess(d as never, () => {})).rejects.toThrow(
      /opentab_app is still a member of pg_read_all_data[\s\S]*REVOKE "pg_read_all_data" FROM "opentab_app" GRANTED BY[\s\S]*database-roles/,
    );
    await pglite.close();
  });

  it("replaces the creator's self-grant by one that may switch and does not inherit, and keeps its admin-only row", async () => {
    const { pglite, d } = await ownerDb("nosuperuser createrole");
    await grantAccess(d as never, () => {});
    const mine =
      "select admin_option, inherit_option, set_option, g.rolname as grantor from pg_auth_members m join pg_roles r on r.oid = m.roleid join pg_roles mem on mem.oid = m.member join pg_roles g on g.oid = m.grantor where r.rolname = 'opentab_app' and mem.rolname = 'dbowner' order by 1, 2, 3";
    const selfRows = async () =>
      ((await pglite.query(mine)).rows as Record<string, unknown>[]).filter(
        (r) => r.grantor === "dbowner",
      );
    // The first run already grants the switch; a creator self-grant that also inherits is replaced.
    await pglite.exec(
      "grant opentab_app to dbowner with inherit true, set true",
    );
    await grantAccess(d as never, () => {});
    expect(await selfRows()).toEqual([
      {
        admin_option: false,
        inherit_option: false,
        set_option: true,
        grantor: "dbowner",
      },
    ]);
    expect(
      (await pglite.query("select count(*)::int as n from (" + mine + ") x"))
        .rows[0],
    ).toEqual({ n: 2 });
    // Run again: still exactly that one, and it still switches.
    await grantAccess(d as never, () => {});
    expect(await selfRows()).toHaveLength(1);
    expect(
      (
        await pglite.query(
          "select pg_has_role('dbowner', 'opentab_app', 'SET') as can, pg_has_role('dbowner', 'opentab_app', 'USAGE') as inherits",
        )
      ).rows,
    ).toEqual([{ can: true, inherits: false }]);
    await pglite.close();
  });

  // The one warning holds every statement, in the order that works, and what to set afterwards.
  const CREATE = (name: string, bypass: boolean) =>
    `CREATE ROLE "${name}" NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION ${bypass ? "" : "NO"}BYPASSRLS;`;
  const WORKER =
    "CREATE ROLE opentab_worker LOGIN PASSWORD '<password>' NOSUPERUSER BYPASSRLS IN ROLE opentab_system;";
  const MEMBER =
    'GRANT "opentab_backup" TO "opentab_system" WITH INHERIT FALSE, SET TRUE;';
  const SWITCH_WARNING = (why: string, statements: string[], then: string) =>
    `backups will fail with "permission denied to set role": ${why}.\n` +
    `Run as a superuser:\n${statements.join("\n")}\n` +
    `${then}\nSee docs/self-hosting.md#database-roles.`;
  const THEN_WORKER =
    "Then run db-sync again, and set SYSTEM_DATABASE_URL to postgres://opentab_worker:<password>@<host>:5432/<database>, or set BACKUP_DATABASE_URL to a login that can read every table.";
  const backupWarnings = (all: string[]) =>
    all.filter((w) => w.startsWith("backups will fail"));

  it("warns when the owner may not switch to opentab_backup, with the whole way out", async () => {
    const { pglite, d } = await ownerDb("nosuperuser createrole bypassrls");
    const warnings: string[] = [];
    await grantAccess(d as never, (m) => warnings.push(m));
    expect(warnings).toEqual([
      SWITCH_WARNING(
        "dbowner may not switch to opentab_backup",
        [WORKER],
        THEN_WORKER,
      ),
    ]);
    await pglite.close();
  });

  it("prints the roles and the membership first when this user cannot create them", async () => {
    const { pglite, d } = await ownerDb("nosuperuser nocreaterole");
    const warnings: string[] = [];
    await grantAccess(d as never, (m) => warnings.push(m));
    expect(backupWarnings(warnings)).toEqual([
      SWITCH_WARNING(
        "opentab_backup does not exist",
        [
          CREATE("opentab_system", true),
          CREATE("opentab_backup", true),
          MEMBER,
          WORKER,
        ],
        THEN_WORKER,
      ),
    ]);
    await pglite.close();
  });

  it("prints the membership when the roles exist and it is missing", async () => {
    const { pglite, d } = await ownerDb("nosuperuser createrole bypassrls");
    await grantAccess(d as never, () => {});
    await pglite.exec("reset session authorization");
    await pglite.exec("revoke opentab_backup from opentab_system");
    await pglite.exec("set session authorization dbowner");
    const warnings: string[] = [];
    await grantAccess(d as never, (m) => warnings.push(m));
    // The owner re-creates the membership itself, but may still not switch.
    expect(backupWarnings(warnings)).toEqual([
      SWITCH_WARNING(
        "dbowner may not switch to opentab_backup",
        [WORKER],
        THEN_WORKER,
      ),
    ]);
    await pglite.close();
  });

  it("judges the login of SYSTEM_DATABASE_URL, and BACKUP_DATABASE_URL needs none", async () => {
    const { pglite, d } = await ownerDb("nosuperuser createrole bypassrls");
    await grantAccess(d as never, () => {});
    // A login that exists but is not in opentab_system: one GRANT.
    await pglite.exec("reset session authorization");
    await pglite.exec("create role opentab_worker login bypassrls");
    await pglite.exec("set session authorization dbowner");
    let warnings: string[] = [];
    await grantAccess(d as never, (m) => warnings.push(m), "opentab_worker");
    expect(backupWarnings(warnings)).toEqual([
      SWITCH_WARNING(
        "opentab_worker may not switch to opentab_backup",
        ['GRANT "opentab_system" TO "opentab_worker";'],
        "Then run db-sync again, or set BACKUP_DATABASE_URL to a login that can read every table.",
      ),
    ]);
    // Once it is in opentab_system the warning is gone.
    await pglite.exec("reset session authorization");
    await pglite.exec("grant opentab_system to opentab_worker");
    await pglite.exec("set session authorization dbowner");
    warnings = [];
    await grantAccess(d as never, (m) => warnings.push(m), "opentab_worker");
    expect(warnings).toEqual([]);
    // A backup login of its own: nothing to judge.
    warnings = [];
    await grantAccess(d as never, (m) => warnings.push(m), null);
    expect(warnings).toEqual([]);
    await pglite.close();
  });

  it("gives a superuser owner no warning about backups", async () => {
    const warnings: string[] = [];
    await grantAccess(db, (m) => warnings.push(m));
    expect(warnings).toEqual([]);
  });

  it("removes the creator's self-grant on opentab_backup and keeps its admin-only row", async () => {
    const { pglite, d } = await ownerDb("nosuperuser createrole bypassrls");
    await grantAccess(d as never, () => {});
    await pglite.exec(
      "grant opentab_backup to dbowner with inherit true, set true",
    );
    await grantAccess(d as never, () => {});
    const left = (
      await pglite.query(
        "select admin_option, inherit_option, set_option from pg_auth_members m join pg_roles r on r.oid = m.roleid join pg_roles mem on mem.oid = m.member where r.rolname = 'opentab_backup' and mem.rolname = 'dbowner'",
      )
    ).rows;
    expect(left).toEqual([
      { admin_option: true, inherit_option: false, set_option: false },
    ]);
    await pglite.close();
  });

  it("names a table of another owner that opentab_backup cannot read, and only that one", async () => {
    const { pglite, d } = await ownerDb(
      "nosuperuser createrole bypassrls",
      "set role other_owner; create table theirs (id int); reset role",
    );
    const warnings: string[] = [];
    await grantAccess(d as never, (m) => warnings.push(m));
    expect(warnings.filter((w) => w.startsWith("opentab_backup"))).toHaveLength(
      1,
    );
    expect(warnings.join("\n")).toMatch(
      /opentab_backup cannot read public\.theirs[\s\S]*Run as other_owner:\nGRANT SELECT ON TABLE public\.theirs TO "opentab_backup";/,
    );
    const lost = await unreadableRelations(
      async (text: string) => (await pglite.query(text)).rows as never,
    );
    expect(lost.map((r: { name: string }) => r.name)).toEqual([
      "public.theirs",
    ]);
    await pglite.close();
  });

  const AS_OTHER = "set role other_owner;";

  it("stops when a role of ours is a superuser it cannot fix", async () => {
    const { pglite, d } = await ownerDb(
      "nosuperuser createrole",
      "create role opentab_system nologin superuser bypassrls",
    );
    await expect(grantAccess(d as never, () => {})).rejects.toThrow(
      /opentab_system has wrong flags[\s\S]*ALTER ROLE "opentab_system" NOSUPERUSER[\s\S]*database-roles/,
    );
    await pglite.close();
  });

  it("only warns when opentab_system lacks BYPASSRLS", async () => {
    const { pglite, d } = await ownerDb(
      "nosuperuser createrole",
      "create role opentab_system nologin nobypassrls",
    );
    const warnings: string[] = [];
    await grantAccess(d as never, (m) => warnings.push(m));
    expect(warnings.join("\n")).toMatch(/opentab_system has wrong flags/);
    await pglite.close();
  });

  it("stops on a schema right that a refused REVOKE left in place", async () => {
    const { pglite, d } = await ownerDb(
      "nosuperuser createrole",
      "create role opentab_app nologin; grant create on schema public to opentab_app",
    );
    await expect(grantAccess(d as never, () => {})).rejects.toThrow(
      /REVOKE CREATE ON SCHEMA public FROM "opentab_app"/,
    );
    await pglite.close();
  });

  it("stops when PUBLIC holds EXECUTE on a SECURITY DEFINER function it cannot revoke", async () => {
    const { pglite, d } = await ownerDb(
      "nosuperuser createrole",
      `${AS_OTHER} create function sd() returns int language sql security definer as 'select 1'; reset role`,
    );
    await expect(grantAccess(d as never, () => {})).rejects.toThrow(
      /REVOKE EXECUTE ON ROUTINE public\.sd\(\) FROM PUBLIC/,
    );
    await pglite.close();
  });

  it("revokes PUBLIC EXECUTE even when no role can be created", async () => {
    const { pglite, d } = await ownerDb("nosuperuser nocreaterole");
    await pglite.exec(
      "grant execute on function resolve_share_package(text) to public",
    );
    await grantAccess(d as never, () => {});
    const r = await pglite.query(
      "select has_function_privilege('public', 'resolve_share_package(text)', 'EXECUTE') as ok",
    );
    expect(r.rows).toEqual([{ ok: false }]);
    await pglite.close();
  });

  it("stops on a table right wider than wanted that it cannot revoke", async () => {
    const { pglite, d } = await ownerDb(
      "nosuperuser createrole",
      `create role opentab_system nologin bypassrls;
       ${AS_OTHER} create table theirs (id int); grant insert on theirs to opentab_system; reset role`,
    );
    await expect(grantAccess(d as never, () => {})).rejects.toThrow(
      /REVOKE INSERT ON TABLE public\.theirs FROM "opentab_system"/,
    );
    await pglite.close();
  });

  it("stops on a table right that PUBLIC gives, with a command for PUBLIC", async () => {
    const { pglite, d } = await ownerDb(
      "nosuperuser createrole",
      `create role opentab_system nologin bypassrls;
       ${AS_OTHER} create table theirs (id int); grant select on theirs to public; reset role`,
    );
    await expect(grantAccess(d as never, () => {})).rejects.toThrow(
      /REVOKE SELECT ON TABLE public\.theirs FROM PUBLIC/,
    );
    await pglite.close();
  });

  it("stops on a grant option and names it", async () => {
    const { pglite, d } = await ownerDb(
      "nosuperuser createrole",
      `create role opentab_app nologin;
       ${AS_OTHER} create table theirs (id int); grant select on theirs to opentab_app with grant option; reset role`,
    );
    await expect(grantAccess(d as never, () => {})).rejects.toThrow(
      /REVOKE GRANT OPTION FOR SELECT ON TABLE public\.theirs FROM "opentab_app"/,
    );
    await pglite.close();
  });

  it("stops on PUBLIC EXECUTE on a SECURITY DEFINER procedure, with no role creatable", async () => {
    const { pglite, d } = await ownerDb(
      "nosuperuser nocreaterole",
      `${AS_OTHER} create procedure sdp() language sql security definer as 'select 1'; reset role`,
    );
    await expect(grantAccess(d as never, () => {})).rejects.toThrow(
      /REVOKE EXECUTE ON ROUTINE public\.sdp\(\) FROM PUBLIC/,
    );
    await pglite.close();
  });

  it("fails a test database on any warning unless the test collects them", async () => {
    const { pglite, d } = await ownerDb("nosuperuser nocreaterole");
    await expect(grantAccess(d as never)).rejects.toThrow(
      /unexpected access warning/,
    );
    await pglite.close();
  });
});

// Runs the SQL a failed applyAccess printed ("Run as <who>: <sql>." lines), as the user it names.
async function runPrinted(pglite: PGlite, message: string) {
  const lines = [...message.matchAll(/^Run as (.+):\n((?:.+;\n?)+)/gm)];
  expect(lines.length).toBeGreaterThan(0);
  for (const [, who, text] of lines) {
    await pglite.exec("set session authorization postgres");
    const found = await pglite.query(
      "select 1 from pg_roles where rolname = $1",
      [who],
    );
    if (found.rows.length > 0) await pglite.exec(`set role "${who}"`);
    await pglite.exec(text);
    await pglite.exec("reset role");
    await pglite.exec("set session authorization dbowner");
  }
}
const stopMessage = async (d: unknown) => {
  try {
    await grantAccess(d as never, () => {});
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("expected applyAccess to stop");
};

describe("applyAccess: scope and printed SQL", () => {
  it("leaves another application's schema alone", async () => {
    const { pglite, d } = await ownerDb(
      "nosuperuser createrole",
      `create schema other_app; create table other_app.t(id int); grant select on other_app.t to public;
       create function other_app.sd() returns int language sql security definer as 'select 1';
       grant all on schema other_app to public; create role opentab_system nologin bypassrls`,
    );
    const snap = async () => [
      (
        await pglite.query(
          "select relname, relacl::text from pg_class where relnamespace='other_app'::regnamespace order by 1",
        )
      ).rows,
      (
        await pglite.query(
          "select proacl::text from pg_proc where pronamespace='other_app'::regnamespace",
        )
      ).rows,
      (
        await pglite.query(
          "select nspacl::text from pg_namespace where nspname='other_app'",
        )
      ).rows,
    ];
    const before = await snap();
    const warnings: string[] = [];
    await grantAccess(d as never, (m) => warnings.push(m));
    expect(await snap()).toEqual(before);
    // Only opentab_backup is missing, which this owner may not create: its warning, and the one
    // that backups cannot switch to it.
    expect(warnings.join()).not.toMatch(/other_app/);
    expect(warnings).toHaveLength(2);
    await pglite.close();
  });

  it("leaves an extension's schema and objects alone", async () => {
    const pglite = newPGlite({ extensions: { pg_trgm, fuzzystrmatch } });
    const d = drizzle(pglite);
    await pglite.exec(
      "create schema ext_s; create extension pg_trgm schema ext_s; create extension fuzzystrmatch",
    );
    await migrate(d, {
      migrationsFolder: join(import.meta.dirname, "..", "..", "migrations"),
    });
    const snap = async () =>
      (
        await pglite.query(
          "select p.oid::regprocedure::text as f, proacl::text from pg_proc p join pg_depend x on x.objid = p.oid and x.deptype = 'e' where pronamespace in ('ext_s'::regnamespace, 'public'::regnamespace) order by 1",
        )
      ).rows;
    const before = await snap();
    expect(before.length).toBeGreaterThan(10);
    await grantAccess(d as never);
    expect(await snap()).toEqual(before);
    await pglite.close();
  });

  it("repairs a right that a third role granted", async () => {
    await run("create role mid");
    await run("grant select on contact to mid with grant option");
    await run("set role mid");
    await run("grant select on contact to opentab_system");
    await run("reset role");
    await grantAccess(db);
    expect(await can("opentab_system", "SELECT", "contact")).toBe(false);
  });

  it("repairs the PUBLIC rights in our schemas and keeps schema USAGE", async () => {
    await run("grant select on contact to public");
    await run("grant create on schema public to public");
    await run(
      "grant execute on function resolve_share_package(text) to public",
    );
    const warnings: string[] = [];
    await grantAccess(db, (m) => warnings.push(m));
    expect(warnings.join()).toMatch(
      /removed PUBLIC SELECT on public\.contact[\s\S]*GRANT SELECT ON TABLE public\.contact TO <login>/,
    );
    const r = await rows(
      `select 'table' as k, a.privilege_type as p from pg_class c, aclexplode(c.relacl) a where c.oid = 'public.contact'::regclass and a.grantee = 0
       union all select 'schema', a.privilege_type from pg_namespace n, aclexplode(n.nspacl) a where n.nspname = 'public' and a.grantee = 0
       union all select 'function', a.privilege_type from pg_proc p, aclexplode(p.proacl) a where p.proname = 'resolve_share_package' and a.grantee = 0`,
    );
    expect(r).toEqual([{ k: "schema", p: "USAGE" }]);
  });

  it.each([
    [
      "alter table expense_group rename to expense_group_x",
      /APP_TABLE_RIGHTS names expense_group/,
    ],
    [
      "alter table mailbox_account drop column enabled",
      /mailbox_account\.enabled/,
    ],
    ["drop table job_outbox", /job_outbox/],
  ])("throws on a wrong key in the list: %s", async (text, re) => {
    await run(text);
    await expect(grantAccess(db, () => {})).rejects.toThrow(re);
  });

  it("refuses a server below 16 before touching anything", async () => {
    const mock = vi.fn(async () => [{ v: "15.4", n: 150004 }]);
    await expect(applyAccess(mock, { warn: () => {} })).rejects.toThrow(
      /PostgreSQL 16 or newer is required, this server is 15\.4/,
    );
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("tolerates losing a CREATE ROLE race", async () => {
    const pglite = newPGlite();
    const d = drizzle(pglite);
    await migrate(d, {
      migrationsFolder: join(import.meta.dirname, "..", "..", "migrations"),
    });
    await pglite.exec(
      "create role opentab_app nologin; create role opentab_system nologin bypassrls",
    );
    let first = true;
    const warnings: string[] = [];
    await d.transaction((tx) =>
      applyAccess(
        async (text: string) => {
          if (first && text.startsWith("SELECT rolname,")) {
            first = false;
            return [];
          }
          return (await tx.execute(sql.raw(text))).rows;
        },
        { warn: (m: string) => warnings.push(m) },
      ),
    );
    expect(warnings).toEqual([]);
    await pglite.close();
  });

  const BOTH =
    "create role opentab_system nologin bypassrls; set role other_owner; create table theirs (id int);";
  it.each([
    [
      "a membership it cannot remove",
      "create role opentab_app nologin; grant pg_read_all_data to opentab_app",
    ],
    [
      "a superuser role",
      "create role opentab_system nologin superuser bypassrls",
    ],
    [
      "a schema right",
      "create role opentab_app nologin; grant create on schema public to opentab_app",
    ],
    [
      "PUBLIC EXECUTE on a SECURITY DEFINER function",
      "set role other_owner; create function sd() returns int language sql security definer as 'select 1'; reset role",
    ],
    [
      "a wide table right",
      `${BOTH} grant insert on theirs to opentab_system; reset role`,
    ],
    [
      "a PUBLIC table right",
      `${BOTH} grant select on theirs to public; reset role`,
    ],
    [
      "a grant option",
      `create role opentab_app nologin; set role other_owner; create table theirs (id int); grant select on theirs to opentab_app with grant option; reset role`,
    ],
    [
      "default privileges",
      "create role opentab_app nologin; alter default privileges for role other_owner in schema public grant select on tables to opentab_app",
    ],
  ])("the printed SQL fixes the stop: %s", async (_name, before) => {
    const { pglite, d } = await ownerDb("nosuperuser createrole", before);
    await runPrinted(pglite, await stopMessage(d));
    await expect(grantAccess(d as never, () => {})).resolves.toBeUndefined();
    await pglite.close();
  });

  it("the printed SQL fixes a table owned by opentab_app", async () => {
    await run("alter table contact owner to opentab_app");
    await run("alter table drizzle.__drizzle_migrations owner to opentab_app");
    const err = await grantAccess(db, () => {}).catch((e: Error) => e);
    expect((err as Error).message).toMatch(
      /Run as a superuser:\nREASSIGN OWNED BY "opentab_app" TO/,
    );
    await run(
      (err as Error).message.match(/^Run as a superuser:\n(.+);$/m)![1],
    );
    await expect(grantAccess(db, () => {})).resolves.toBeUndefined();
  });
});
