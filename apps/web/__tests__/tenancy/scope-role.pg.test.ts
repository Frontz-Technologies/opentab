/**
 * The role of a tenant scope on real PostgreSQL connections: it ends with the
 * transaction and never stays on a pooled connection. Runs only with
 * TENANCY_PG=1 and DATABASE_URL naming a migrated database owned by a
 * superuser; CI fails the file when TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import { inOrg, inUser } from "@/lib/tenancy";

const enabled = process.env.TENANCY_PG === "1";
const PASSWORD = "scope-role-pg-test";
const suffix = randomUUID().slice(0, 8).replace(/-/g, "");
const MEMBER = `scope_member_${suffix}`;
const NO_SET = `scope_noset_${suffix}`;
const SIDE = `scope_side_${suffix}`;
const ORG = randomUUID();

let owner: ReturnType<typeof createDb>;
const pools: ReturnType<typeof createDb>[] = [];

function pool(role: string, max = 1): Db {
  const url = new URL(process.env.DATABASE_URL!);
  url.username = role;
  url.password = PASSWORD;
  const made = createDb(url.toString(), { max });
  pools.push(made);
  return made as unknown as Db;
}

async function who(db: Pick<Db, "execute">): Promise<string> {
  const rows = await db.execute<{ u: string }>(
    sql`select current_user::text as u`,
  );
  return (rows as unknown as { u: string }[])[0]!.u;
}

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("the scope role on a pooled connection", () => {
  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 1 });
    await owner.execute(
      sql.raw(
        `create role ${MEMBER} login in role opentab_app password '${PASSWORD}'`,
      ),
    );
    await owner.execute(
      sql.raw(`create role ${NO_SET} login password '${PASSWORD}'`),
    );
    await owner.execute(
      sql.raw(`grant opentab_app to ${NO_SET} with inherit true, set false`),
    );
    await owner.execute(sql.raw(`create role ${SIDE} nologin`));
    await owner.execute(
      sql.raw(`grant ${SIDE} to ${MEMBER} with inherit false, set true`),
    );
  });

  afterAll(async () => {
    for (const made of pools) await made.$client.end({ timeout: 5 });
    await owner.execute(sql.raw(`drop role if exists ${MEMBER}`));
    await owner.execute(sql.raw(`drop role if exists ${NO_SET}`));
    await owner.execute(sql.raw(`drop role if exists ${SIDE}`));
    await owner.$client.end({ timeout: 5 });
  });

  it("runs the scope as opentab_app and gives the connection back as the login", async () => {
    const db = pool(MEMBER);
    expect(await who(db)).toBe(MEMBER);
    expect(await inOrg({ orgId: ORG }, (tx) => who(tx), { base: db })).toBe(
      "opentab_app",
    );
    expect(await who(db)).toBe(MEMBER);
    expect(
      await inUser("u", (tx) => who(tx), { base: db, readOnly: true }),
    ).toBe("opentab_app");
    expect(await who(db)).toBe(MEMBER);
  });

  it("gives the connection back after a rollback", async () => {
    const db = pool(MEMBER);
    await expect(
      inOrg(
        { orgId: ORG },
        async () => {
          throw new Error("boom");
        },
        { base: db },
      ),
    ).rejects.toThrow("boom");
    expect(await who(db)).toBe(MEMBER);
  });

  it("gives a fresh connection back after the connection was lost", async () => {
    const db = pool(MEMBER);
    await expect(
      inOrg(
        { orgId: ORG },
        (tx) => tx.execute(sql`select pg_terminate_backend(pg_backend_pid())`),
        { base: db },
      ),
    ).rejects.toThrow();
    expect(await who(db)).toBe(MEMBER);
  });

  it("judges the login, not a role set on the connection", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const db = pool(MEMBER);
      await db.execute(sql.raw(`set role ${SIDE}`));
      expect(await who(db)).toBe(SIDE);
      expect(await inOrg({ orgId: ORG }, (tx) => who(tx), { base: db })).toBe(
        "opentab_app",
      );
      expect(await who(db)).toBe(SIDE);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("works as the login, with one warning that prints the SQL, when it cannot switch", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const db = pool(NO_SET);
      for (let i = 0; i < 2; i++) {
        expect(await inOrg({ orgId: ORG }, (tx) => who(tx), { base: db })).toBe(
          NO_SET,
        );
      }
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain(
        `GRANT opentab_app TO \\"${NO_SET}\\" WITH INHERIT FALSE, SET TRUE;`,
      );
    } finally {
      warn.mockRestore();
    }
  });
});
