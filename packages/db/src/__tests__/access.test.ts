import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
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
    await grantAccess(db);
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
  it("stops when a runtime role owns a table", async () => {
    await run("alter table contact owner to opentab_app");
    await expect(grantAccess(db, () => {})).rejects.toThrow(
      /REASSIGN OWNED BY "opentab_app" TO/,
    );
  });

  it("stops on a column right that PUBLIC gives to opentab_system", async () => {
    await run("grant select (display_name) on contact to public");
    await expect(grantAccess(db, () => {})).rejects.toThrow(
      /REVOKE SELECT \("display_name"\) ON TABLE public\.contact FROM PUBLIC/,
    );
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

// A database whose owner is no superuser: it migrates, then applyAccess does what it may.
async function ownerDb(attrs: string, before = "") {
  const pglite = new PGlite();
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
    expect(warnings).toHaveLength(2);
    const r = await pglite.query(
      "select count(*)::int as n from pg_class where relname = 'contact'",
    );
    expect(r.rows).toEqual([{ n: 1 }]);
    await pglite.close();
  });

  it("warns about a table owned by another role and rights the others", async () => {
    const { pglite, d } = await ownerDb(
      "nosuperuser createrole",
      "set role other_owner; create table theirs (id int); reset role",
    );
    const warnings: string[] = [];
    await grantAccess(d as never, (m) => warnings.push(m));
    expect(warnings.join("\n")).toMatch(
      /other_owner\.theirs[\s\S]*ALTER TABLE public\.theirs OWNER TO "dbowner"/,
    );
    const r = await pglite.query(
      "select has_table_privilege('opentab_app', 'public.contact', 'SELECT') as ok, has_table_privilege('opentab_app', 'public.theirs', 'SELECT') as theirs",
    );
    expect(r.rows).toEqual([{ ok: true, theirs: false }]);
    await pglite.close();
  });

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

  it("removes the creator's self-grant and keeps its admin-only row", async () => {
    const { pglite, d } = await ownerDb("nosuperuser createrole");
    await grantAccess(d as never, () => {});
    const admin =
      "select admin_option, inherit_option, set_option, g.rolname as grantor from pg_auth_members m join pg_roles r on r.oid = m.roleid join pg_roles mem on mem.oid = m.member join pg_roles g on g.oid = m.grantor where r.rolname = 'opentab_app' and mem.rolname = 'dbowner' order by 1, 2, 3";
    await pglite.exec(
      "grant opentab_app to dbowner with inherit true, set true",
    );
    expect((await pglite.query(admin)).rows.length).toBe(2);
    await grantAccess(d as never, () => {});
    const left = (await pglite.query(admin)).rows as Record<string, unknown>[];
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({
      admin_option: true,
      inherit_option: false,
      set_option: false,
    });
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
