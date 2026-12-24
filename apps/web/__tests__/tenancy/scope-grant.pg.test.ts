/**
 * The switch to opentab_app for the login that runs db-sync, on real PostgreSQL: db-sync
 * grants it, keeps it on the next run, and the tenant scope then runs as opentab_app. Runs only
 * with TENANCY_PG=1 and DATABASE_URL naming a superuser's database; CI fails the file when
 * TENANCY_PG is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import { runMigrations } from "../../../../packages/db/scripts/migrate.mjs";
import { inOrg } from "@/lib/tenancy";

const enabled = process.env.TENANCY_PG === "1";
const PASSWORD = "scope-grant-pg-test";
const suffix = randomUUID().slice(0, 8).replace(/-/g, "");
const DB = `scope_grant_${suffix}`;
const OWNER = `scope_grant_owner_${suffix}`;
const ORG = randomUUID();

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)(
  "a CREATEROLE owner keeps its switch to opentab_app",
  () => {
    let admin: ReturnType<typeof createDb>;
    const pools: ReturnType<typeof createDb>[] = [];
    const url = (user?: string) => {
      const u = new URL(process.env.DATABASE_URL!);
      u.pathname = `/${user ? DB : u.pathname.slice(1)}`;
      if (user) {
        u.username = user;
        u.password = PASSWORD;
      }
      return u.toString();
    };
    const dbSync = async () => {
      const out: string[] = [];
      const code = await runMigrations(url(OWNER), {
        stderr: { write: (s: string) => out.push(s) > 0 } as never,
      });
      return { code, out: out.join("") };
    };
    const rights = async () => {
      const rows = await admin.execute<{ can: boolean; inherits: boolean }>(
        sql.raw(
          `select pg_has_role('${OWNER}', 'opentab_app', 'SET') as can, pg_has_role('${OWNER}', 'opentab_app', 'USAGE') as inherits`,
        ),
      );
      return (rows as unknown as { can: boolean; inherits: boolean }[])[0];
    };

    beforeAll(async () => {
      admin = createDb(process.env.DATABASE_URL!, { max: 1 });
      await admin.execute(
        sql.raw(
          `create role ${OWNER} login nosuperuser createrole password '${PASSWORD}'`,
        ),
      );
      await admin.execute(sql.raw(`create database ${DB} owner ${OWNER}`));
      // What CREATE ROLE by this owner would have left it: admin only, no switch.
      await admin.execute(
        sql.raw(
          `grant opentab_app to ${OWNER} with admin true, inherit false, set false`,
        ),
      );
    });

    afterAll(async () => {
      for (const p of pools) await p.$client.end({ timeout: 5 });
      await admin.execute(
        sql.raw(`drop database if exists ${DB} with (force)`),
      );
      await admin.execute(sql.raw(`drop role if exists ${OWNER}`));
      await admin.$client.end({ timeout: 5 });
    });

    it("grants the switch, keeps it on the second db-sync, and scopes run as opentab_app", async () => {
      expect((await rights())?.can).toBe(false);
      for (let run = 0; run < 2; run++) {
        expect((await dbSync()).code, `db-sync ${run + 1}`).toBe(0);
        expect(await rights(), `after db-sync ${run + 1}`).toEqual({
          can: true,
          inherits: false,
        });
      }
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const base = createDb(url(OWNER), { max: 1 });
        pools.push(base);
        const who = async (tx: Pick<Db, "execute">) =>
          (
            (await tx.execute(
              sql`select current_user::text as u`,
            )) as unknown as {
              u: string;
            }[]
          )[0]!.u;
        expect(
          await inOrg({ orgId: ORG }, who, { base: base as unknown as Db }),
        ).toBe("opentab_app");
        expect(warn).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });
  },
);
