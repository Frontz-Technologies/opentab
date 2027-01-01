import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import {
  asRole,
  createTestDb,
  grantAccess,
  type TestDatabase,
} from "@opentab/db/test-utils";
import { unreadableRelations } from "../../../../packages/db/scripts/access.mjs";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeEach(async () => {
  ({ db, teardown } = await createTestDb());
});
afterEach(() => teardown());

const raw = (text: string) => db.execute(sql.raw(text));
const rows = async (text: string) =>
  (await raw(text)).rows as Record<string, unknown>[];
// The SQLSTATE of a refused statement, or null when it ran.
const state = (text: string) =>
  raw(text).then(
    () => null,
    (e: { code?: string; cause?: { code?: string } }) =>
      e.code ?? e.cause?.code ?? "other",
  );
const seedTwoOrgs = async () => {
  await raw(
    "insert into organisation (name, slug, default_currency, country_code, time_zone) values ('One', 'one', 'EUR', 'CH', 'UTC'), ('Two', 'two', 'EUR', 'CH', 'UTC')",
  );
  await raw(
    "insert into contact (org_id, display_name) select id, 'C ' || slug from organisation",
  );
};

describe("opentab_backup", () => {
  it("can read every relation of public and drizzle, by catalog and by a real select", async () => {
    const rels = await rows(
      `select format('%I.%I', n.nspname, c.relname) as name, c.relkind from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname in ('public', 'drizzle') and c.relkind in ('r', 'p', 'v', 'm', 'S') order by 1`,
    );
    expect(rels.length).toBeGreaterThan(20);
    // Tables whose own grants are narrow (append-only, no read for the system role).
    expect(rels.map((r) => r.name)).toEqual(
      expect.arrayContaining(["public.audit_event", "public.idempotency_key"]),
    );
    const lacking = await rows(
      `select format('%I.%I', n.nspname, c.relname) as name from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname in ('public', 'drizzle') and c.relkind in ('r', 'p', 'v', 'm', 'S')
       and not has_table_privilege('opentab_backup', c.oid, 'SELECT')`,
    );
    expect(lacking).toEqual([]);
    await asRole(db, "opentab_backup");
    await raw("set row_security = off");
    for (const r of rels) {
      const text =
        r.relkind === "S"
          ? `select last_value from ${r.name}`
          : `select 1 from ${r.name} limit 1`;
      expect(await state(text), String(r.name)).toBeNull();
    }
  });

  it("reads every organisation's rows when row-level security is off", async () => {
    await seedTwoOrgs();
    await asRole(db, "opentab_backup");
    await raw("set row_security = off");
    expect(await rows("select count(*)::int as n from contact")).toEqual([
      { n: 2 },
    ]);
  });

  it("writes nothing and reads no password hash", async () => {
    await seedTwoOrgs();
    await asRole(db, "opentab_backup");
    await raw("set row_security = off");
    for (const text of [
      "insert into contact (org_id, display_name) select id, 'x' from organisation",
      "update contact set display_name = 'x'",
      "delete from contact",
      "create table backup_made_this (id int)",
      "select * from pg_authid",
    ]) {
      expect(await state(text), text).toBe("42501");
    }
  });

  it("fails loudly, and db-sync repairs it, when a read right is missing", async () => {
    await raw("revoke select on contact from opentab_backup");
    await asRole(db, "opentab_backup");
    expect(await state("select 1 from contact")).toBe("42501");
    await raw("reset role");
    await grantAccess(db);
    await asRole(db, "opentab_backup");
    expect(await state("select 1 from contact")).toBeNull();
  });

  it("fails loudly, and db-sync repairs it, without BYPASSRLS", async () => {
    await seedTwoOrgs();
    await raw("alter role opentab_backup nobypassrls");
    await asRole(db, "opentab_backup");
    await raw("set row_security = off");
    expect(await state("select 1 from contact")).toBe("42501");
    await raw("reset role");
    await grantAccess(db, () => {});
    expect(
      await rows(
        "select rolbypassrls from pg_roles where rolname = 'opentab_backup'",
      ),
    ).toEqual([{ rolbypassrls: true }]);
  });

  it("is reached from opentab_system by SET ROLE, and not without it", async () => {
    await seedTwoOrgs();
    await raw("set session authorization opentab_system");
    await raw("set row_security = off");
    expect(await state("select 1 from contact")).toBe("42501");
    expect(await state("set role opentab_backup")).toBeNull();
    expect(await state("select 1 from contact")).toBeNull();
  });

  it("is not reached from a login that is only in opentab_app", async () => {
    await raw("create role qa_login login in role opentab_app");
    await raw("set session authorization qa_login");
    expect(await state("set role opentab_backup")).toBe("42501");
    expect(await state("set role opentab_system")).toBe("42501");
  });

  it("has no unreadable relation, also in a new schema", async () => {
    const run = async (text: string) => (await raw(text)).rows;
    expect(await unreadableRelations(run)).toEqual([]);
    await raw("create schema extra");
    await raw("create table extra.t (id int)");
    await raw("create sequence extra.s");
    expect(await unreadableRelations(run)).toHaveLength(2);
    await grantAccess(db);
    expect(await unreadableRelations(run)).toEqual([]);
    await asRole(db, "opentab_backup");
    expect(await state("select 1 from extra.t")).toBeNull();
    expect(await state("select last_value from extra.s")).toBeNull();
  });
});
