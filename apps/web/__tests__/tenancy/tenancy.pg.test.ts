/**
 * Pooled-connection checks for the tenant transaction. PGlite has one
 * connection, so these need real PostgreSQL: they run only when TENANCY_PG=1
 * and DATABASE_URL names a migrated database owned by a superuser. CI runs
 * them in their own step. The runtime role gets a login for the run and loses
 * it again afterwards.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import { contacts, organisations } from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";

const enabled = process.env.TENANCY_PG === "1";
const PASSWORD = "tenancy-pg-test";

const orgA = randomUUID();
const orgB = randomUUID();

let owner: ReturnType<typeof createDb>;
const pools: ReturnType<typeof createDb>[] = [];

function appPool(max: number): Db {
  const url = new URL(process.env.DATABASE_URL!);
  url.username = "opentab_app";
  url.password = PASSWORD;
  const pool = createDb(url.toString(), { max });
  pools.push(pool);
  return pool as unknown as Db;
}

async function setting(db: Db): Promise<string | null> {
  const rows = await db.execute<{ v: string | null }>(
    sql`select current_setting('app.org_id', true) as v`,
  );
  return (rows as unknown as { v: string | null }[])[0]?.v ?? null;
}

describe.skipIf(!enabled)("tenant transaction on a pooled connection", () => {
  beforeAll(async () => {
    owner = createDb(process.env.DATABASE_URL!, { max: 1 });
    await owner.execute(
      sql`alter role opentab_app login password 'tenancy-pg-test'`,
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
    await owner.execute(sql`alter role opentab_app nologin`);
    for (const pool of [owner, ...pools])
      await pool.$client.end({ timeout: 5 });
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
    const read = (orgId: string) =>
      inOrg(
        { orgId },
        async (tx) => {
          await tx.execute(sql`select pg_sleep(0.3)`);
          return (await tx.select().from(contacts)).map((r) => r.displayName);
        },
        { base: db },
      );
    const [a, b] = await Promise.all([read(orgA), read(orgB)]);
    expect(a).toEqual(["A contact"]);
    expect(b).toEqual(["B contact"]);
  });

  it("rolls back on an error and leaves no setting behind", async () => {
    const db = appPool(1);
    await expect(
      inOrg(
        { orgId: orgA },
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
    const rows = await owner
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, orgA));
    expect(rows.map((r) => r.displayName)).toEqual(["A contact"]);
  });
});
