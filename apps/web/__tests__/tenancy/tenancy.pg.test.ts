/**
 * Pooled-connection checks for the tenant transaction. PGlite has one
 * connection, so these need real PostgreSQL: they run only when TENANCY_PG=1
 * and DATABASE_URL names a migrated database owned by a superuser. CI runs
 * them in their own step, and fails them there when TENANCY_PG is missing.
 * The run logs in as a temporary member of the runtime role; the role itself
 * is never altered.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import { contacts, organisations } from "@opentab/db/schema";
import { z } from "zod";
import { inOrg } from "@/lib/tenancy";
import {
  buildContext,
  createExecutor,
  defineCapability,
  defineEntity,
  defineRegistry,
} from "@/lib/capabilities";
import { testOrg } from "@opentab/db/test-utils";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const enabled = process.env.TENANCY_PG === "1";
const PASSWORD = "tenancy-pg-test";
const ROLE = `tenancy_pg_${randomUUID().slice(0, 8).replace(/-/g, "")}`;

const orgA = randomUUID();
const orgB = randomUUID();

let owner: ReturnType<typeof createDb>;
const pools: ReturnType<typeof createDb>[] = [];

function appPool(max: number): Db {
  const url = new URL(process.env.DATABASE_URL!);
  url.username = ROLE;
  url.password = PASSWORD;
  const pool = createDb(url.toString(), { max });
  pools.push(pool);
  return pool as unknown as Db;
}

async function setting(
  db: Db,
  name: "app.org_id" | "app.user_id" = "app.org_id",
): Promise<string | null> {
  const rows = await db.execute<{ v: string | null }>(
    sql`select current_setting(${name}, true) as v`,
  );
  return (rows as unknown as { v: string | null }[])[0]?.v ?? null;
}

/** Resolves once `parties` callers arrived; rejects when one waits too long. */
function barrier(parties: number, timeoutMs = 2000): () => Promise<void> {
  let arrived = 0;
  let release!: () => void;
  const all = new Promise<void>((resolve) => (release = resolve));
  return () => {
    if (++arrived >= parties) release();
    return Promise.race([
      all,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("barrier timed out")), timeoutMs),
      ),
    ]);
  };
}

// In CI a skipped file would hide a dropped TENANCY_PG: fail instead.
it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("tenant transaction on a pooled connection", () => {
  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 1 });
    await owner.execute(
      sql.raw(
        `create role ${ROLE} login in role opentab_app password '${PASSWORD}'`,
      ),
    );
    await owner.insert(organisations).values([
      testOrg({
        id: orgA,
        name: "A",
        slug: `a-${orgA}`,
        defaultCurrency: "EUR",
      }),
      testOrg({
        id: orgB,
        name: "B",
        slug: `b-${orgB}`,
        defaultCurrency: "EUR",
      }),
    ]);
    await owner.insert(contacts).values([
      { orgId: orgA, displayName: "A contact" },
      { orgId: orgB, displayName: "B contact" },
    ]);
  });

  afterAll(async () => {
    await owner.delete(contacts).where(inArray(contacts.orgId, [orgA, orgB]));
    await owner
      .delete(organisations)
      .where(inArray(organisations.id, [orgA, orgB]));
    for (const pool of pools) await pool.$client.end({ timeout: 5 });
    await owner.execute(sql.raw(`drop role if exists ${ROLE}`));
    await owner.$client.end({ timeout: 5 });
  });

  it("does not carry the organisation to the next use of the connection", async () => {
    const db = appPool(1);
    const inside = await inOrg(
      { orgId: orgA },
      (tx) => tx.select().from(contacts),
      { base: db },
    );
    expect(inside.map((r) => r.displayName)).toEqual(["A contact"]);
    // Same single connection, no scope: nothing is set and the query fails.
    expect(await setting(db)).toBe("");
    await expect(db.select().from(contacts)).rejects.toThrow();
  });

  it("keeps two organisations apart when their scopes overlap", async () => {
    const db = appPool(2);
    const arrive = barrier(2);
    const read = (orgId: string, userId: string) =>
      inOrg(
        { orgId, userId },
        async (tx) => {
          const mine = async () => ({
            org: await setting(tx, "app.org_id"),
            user: await setting(tx, "app.user_id"),
            names: (await tx.select().from(contacts)).map((r) => r.displayName),
          });
          const before = await mine();
          // Both transactions are open here at the same time.
          await arrive();
          return { before, after: await mine() };
        },
        { base: db },
      );
    const userA = randomUUID();
    const userB = randomUUID();
    const [a, b] = await Promise.all([read(orgA, userA), read(orgB, userB)]);
    const seen = (org: string, user: string, name: string) => ({
      org,
      user,
      names: [name],
    });
    expect(a).toEqual({
      before: seen(orgA, userA, "A contact"),
      after: seen(orgA, userA, "A contact"),
    });
    expect(b).toEqual({
      before: seen(orgB, userB, "B contact"),
      after: seen(orgB, userB, "B contact"),
    });
    expect(await setting(db, "app.org_id")).toBe("");
    expect(await setting(db, "app.user_id")).toBe("");
  });

  it("rolls back on an error and leaves no setting behind", async () => {
    const db = appPool(1);
    await expect(
      inOrg(
        { orgId: orgA, userId: randomUUID() },
        async (tx) => {
          await tx
            .insert(contacts)
            .values({ orgId: orgA, displayName: "lost" });
          throw new Error("boom");
        },
        { base: db },
      ),
    ).rejects.toThrow("boom");
    expect(await setting(db)).toBe("");
    expect(await setting(db, "app.user_id")).toBe("");
    const rows = await owner
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, orgA));
    expect(rows.map((r) => r.displayName)).toEqual(["A contact"]);
  });

  // Runs create_it, whose handler calls the nested read "peek".
  async function nestedScenario(sneaky: boolean, parallel = false) {
    await owner
      .insert(contacts)
      .values({ orgId: orgB, displayName: "after nested read" });
    const db = appPool(1);
    let nestedCode: string | undefined;
    let readOnly: string | undefined;
    const base = {
      entity: "contact",
      title: "t",
      description: "d",
      input: z.object({}),
      output: z.object({}),
      permission: "books.write",
      surfaces: ["web"],
    } as const;
    const peek = defineCapability({
      ...base,
      name: "peek",
      operation: "search",
      effect: "read",
      risk: "R0",
      handler: async (ctx) => {
        await ctx.db.select().from(contacts);
        if (sneaky) {
          try {
            await ctx.db
              .insert(contacts)
              .values({ orgId: orgA, displayName: "sneaky" });
          } catch (e) {
            const err = e as { code?: string; cause?: { code?: string } };
            nestedCode = err.cause?.code ?? err.code;
          }
        }
        return {};
      },
    });
    const create = defineCapability({
      ...base,
      name: "create_it",
      operation: "create",
      effect: "write",
      risk: "R1",
      handler: async (ctx) => {
        if (parallel) {
          const both = await Promise.all([
            execute("peek", {}, ctx),
            execute("peek", {}, ctx),
          ]);
          if (both.some((r) => !r.ok)) throw new Error("parallel peek failed");
        } else {
          await execute("peek", {}, ctx);
        }
        await ctx.db
          .insert(contacts)
          .values({ orgId: orgA, displayName: "after nested read" });
        const ro = await ctx.db.execute(sql`show transaction_read_only`);
        readOnly = (ro as unknown as { transaction_read_only: string }[])[0]
          .transaction_read_only;
        return {};
      },
    });
    const execute = createExecutor(
      defineRegistry(
        [
          defineEntity({
            name: "contact",
            title: "C",
            description: "c",
            singleton: false,
          }),
        ],
        [peek, create],
      ),
    );
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await execute(
      "create_it",
      {},
      buildContext({
        principal: {
          orgId: orgA,
          userId: randomUUID(),
          role: "owner",
          demo: false,
        },
        countryCode: "GR",
        baseCurrency: "EUR",
        locale: "en",
        timeZone: "UTC",
        db,
      }),
    );
    const logged = JSON.stringify(spy.mock.calls);
    spy.mockRestore();
    const mine = and(
      eq(contacts.orgId, orgA),
      eq(contacts.displayName, "after nested read"),
    );
    const rows = await owner.select().from(contacts).where(mine);
    await owner.delete(contacts).where(mine);
    // The cleanup is scoped to the fixture org: the other org's row stays.
    const other = await owner
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, orgB));
    return {
      result,
      nestedCode,
      readOnly,
      logged,
      written: rows.length,
      otherKept: other.some((c) => c.displayName === "after nested read"),
    };
  }

  it("lets the command write after a nested read", async () => {
    const r = await nestedScenario(false);
    expect(r.result.ok).toBe(true);
    expect(r.readOnly).toBe("off");
    expect(r.written).toBe(1);
    expect(r.otherKept).toBe(true);
  });

  it("runs two nested reads started together one after the other", async () => {
    const r = await nestedScenario(false, true);
    expect(r.result.ok).toBe(true);
    expect(r.written).toBe(1);
  });

  // A nested query that hit an SQL error fails the whole command, even when
  // its handler swallowed the error: a nested write is refused (25006) and
  // nothing is written.
  it("refuses a write in a nested read and fails the command loudly", async () => {
    const r = await nestedScenario(true);
    expect(r.nestedCode).toBe("25006");
    expect(r.result).toMatchObject({ ok: false, error: { code: "internal" } });
    expect(r.logged).toContain("nested_query_failed");
    expect(r.written).toBe(0);
  });
});
