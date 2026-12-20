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
import { eq, inArray, sql } from "drizzle-orm";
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
  throw new Error("TENANCY_PG=1 is required in CI");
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
      { id: orgA, name: "A", slug: `a-${orgA}`, defaultCurrency: "EUR" },
      { id: orgB, name: "B", slug: `b-${orgB}`, defaultCurrency: "EUR" },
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
    // Same single connection, no scope: nothing is set and nothing is visible.
    expect(await setting(db)).toBe("");
    expect(await db.select().from(contacts)).toEqual([]);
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

  it("runs a nested query read-only and gives the command read-write back", async () => {
    const db = appPool(1);
    const sent: string[] = [];
    (
      (db as unknown as { $client: unknown }).$client as unknown as {
        options: { debug: unknown };
      }
    ).options.debug = (_c: number, q: string) =>
      sent.push(q.replace(/\s+/g, " ").slice(0, 90));
    let code: string | undefined;
    let after: string | null = null;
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
        try {
          await ctx.db
            .insert(contacts)
            .values({ orgId: orgA, displayName: "sneaky" });
        } catch (e) {
          const err = e as { code?: string; cause?: { code?: string } };
          code = err.cause?.code ?? err.code;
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
        await execute("peek", {}, ctx);
        await ctx.db
          .insert(contacts)
          .values({ orgId: orgA, displayName: "after nested read" });
        after = await setting(ctx.db as Db, "app.org_id");
        const ro = await ctx.db.execute<{ v: string }>(
          sql`show transaction_read_only`,
        );
        expect(
          (ro as unknown as { transaction_read_only: string }[])[0],
        ).toEqual({ transaction_read_only: "off" });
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
    const result = await execute(
      "create_it",
      {},
      buildContext({
        principal: { orgId: orgA, userId: randomUUID(), role: "owner" },
        countryCode: "GR",
        baseCurrency: "EUR",
        locale: "en",
        timeZone: "UTC",
        db,
      }),
    );
    console.log("PROBE_STATEMENTS " + JSON.stringify(sent));
    expect(result.ok).toBe(true);
    expect(code).toBe("25006");
    expect(after).toBe(orgA);
    const rows = await owner
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, orgA));
    expect(rows.map((r) => r.displayName).sort()).toEqual([
      "A contact",
      "after nested read",
    ]);
    await owner
      .delete(contacts)
      .where(eq(contacts.displayName, "after nested read"));
  });

  // Probe only: how read-only behaves around savepoints on this server.
  it("probes read-only around savepoints", async () => {
    const pool = appPool(1);
    const c = await (
      (pool as unknown as { $client: unknown }).$client as unknown as {
        reserve: () => Promise<{
          unsafe: (q: string) => Promise<unknown>;
          release: () => void;
        }>;
      }
    ).reserve();
    const run = async (q: string) => {
      try {
        const r = (await c.unsafe(q)) as { transaction_read_only?: string }[];
        return r?.[0]?.transaction_read_only ?? "ok";
      } catch (e) {
        return (e as { code?: string }).code ?? "err";
      }
    };
    await c.unsafe("create temp table probe_t(x int)");
    const cases: Record<string, string[]> = {
      a: ["savepoint s", "set transaction read only", "select 1", "release s"],
      b: [
        "savepoint s",
        "set transaction read only",
        "select 1",
        "rollback to s",
        "release s",
      ],
      c: [
        "savepoint s",
        "set transaction read only",
        "insert into probe_t values (1)",
        "rollback to s",
        "release s",
      ],
      d: [
        "savepoint s",
        "set local transaction_read_only = on",
        "select 1",
        "rollback to s",
        "release s",
      ],
    };
    const out: Record<string, unknown> = {
      version: ((await c.unsafe("select version() as v")) as { v: string }[])[0]
        .v,
    };
    for (const [name, steps] of Object.entries(cases)) {
      await c.unsafe("begin");
      const stepResults = [];
      for (const q of steps) stepResults.push(await run(q));
      out[name] = {
        steps: stepResults,
        show: await run("show transaction_read_only"),
        insert: await run("insert into probe_t values (2)"),
      };
      await c.unsafe("rollback");
    }
    c.release();
    console.log("PROBE_JSON " + JSON.stringify(out));
  });
});
