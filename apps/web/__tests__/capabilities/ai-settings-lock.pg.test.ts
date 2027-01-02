/**
 * Two connections, one organisation: an AI settings save waits for another
 * save's lock, and a new key never ends up with another endpoint's address.
 * PGlite has one connection, so these run only against real PostgreSQL
 * (TENANCY_PG=1, see tenancy.pg.test.ts); CI fails them there when TENANCY_PG
 * is missing.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import { aiSettings, organisations } from "@opentab/db/schema";
import { createExecutor, registry } from "@/lib/capabilities";
import { ctxFor } from "../helpers/capability-fixtures";
import { recordingDb } from "../helpers/recording-db";
import { testOrg } from "@opentab/db/test-utils";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const enabled = process.env.TENANCY_PG === "1";
const PASSWORD = "tenancy-pg-test";
const ROLE = `ai_pg_${randomUUID().slice(0, 8).replace(/-/g, "")}`;
const orgs = [randomUUID(), randomUUID()];
const URL_OLD = "https://93.184.216.34/v1";
const URL_NEW = "https://93.184.216.35/v1";

let owner: ReturnType<typeof createDb>;
let pool: Db;
const execute = createExecutor(registry);

const run = (orgId: string, db: Db, input: Record<string, unknown>) => {
  const ctx = ctxFor(db);
  return execute("update_ai_settings", input, {
    ...ctx,
    principal: { ...ctx.principal, orgId },
  });
};

const rowOf = async (orgId: string) =>
  (await owner.select().from(aiSettings).where(eq(aiSettings.orgId, orgId)))[0];

async function waitingForLock() {
  await vi.waitFor(
    async () => {
      const rows = await owner.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`,
      );
      expect((rows as unknown as { n: number }[])[0]?.n).toBeGreaterThan(0);
    },
    { timeout: 5_000 },
  );
}

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("AI settings save lock on two connections", () => {
  beforeAll(async () => {
    process.env.AI_ENCRYPTION_KEY = "ab".repeat(32);
    owner = createDb(process.env.DATABASE_URL!, { max: 2 });
    await owner.execute(
      sql.raw(
        `create role ${ROLE} login in role opentab_app password '${PASSWORD}'`,
      ),
    );
    const url = new URL(process.env.DATABASE_URL!);
    url.username = ROLE;
    url.password = PASSWORD;
    pool = createDb(url.toString(), { max: 4 }) as unknown as Db;
    await owner.insert(organisations).values(
      orgs.map((id) =>
        testOrg({
          id,
          name: id,
          slug: `ai-${id}`,
          defaultCurrency: "EUR",
        }),
      ),
    );
  });

  afterAll(async () => {
    await owner.delete(aiSettings).where(inArray(aiSettings.orgId, orgs));
    await owner.delete(organisations).where(inArray(organisations.id, orgs));
    await (
      pool as unknown as { $client: { end(o: object): Promise<void> } }
    ).$client.end({ timeout: 5 });
    await owner.execute(sql.raw(`drop role if exists ${ROLE}`));
    await owner.$client.end({ timeout: 5 });
  });

  it.each([
    ["no row yet", 0],
    ["a row already saved", 1],
  ])(
    "a new key and a new address saved at once never leave the key on the old address, with %s",
    async (_label, which) => {
      const orgId = orgs[which];
      if (which === 1) {
        const first = await run(orgId, pool, {
          baseUrl: URL_OLD,
          apiKey: "sk-first-key-0000",
        });
        expect(first.ok).toBe(true);
      }
      // Save A takes the lock and holds it; save B asks for the old address.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let isHeld = false;
      const { db: gated } = recordingDb(pool, async () => {
        isHeld = true;
        await gate;
      });
      const a = run(orgId, gated, {
        baseUrl: URL_NEW,
        apiKey: "sk-new-key-1111",
      });
      await vi.waitFor(() => expect(isHeld).toBe(true), { timeout: 5_000 });
      let bDone = false;
      const b = run(orgId, pool, { baseUrl: URL_OLD }).then((r) => {
        bDone = true;
        return r;
      });
      await waitingForLock();
      expect(bDone).toBe(false);
      release();
      expect((await a).ok).toBe(true);
      expect((await b).ok).toBe(true);
      // B ran after A saw the new key: the address went back, the key is gone.
      const row = await rowOf(orgId);
      expect(row.baseUrl).toBe(URL_OLD);
      expect(row.apiKeyEncrypted).toBeNull();
    },
  );
});
