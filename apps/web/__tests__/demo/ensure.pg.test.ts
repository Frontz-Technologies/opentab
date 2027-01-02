/**
 * The demo account made twice at the same moment, on a real PostgreSQL (PGlite
 * has one connection, so two sign-ups cannot overlap there). Runs only when
 * TENANCY_PG=1 and DATABASE_URL names a migrated database; CI runs it in the
 * "Real Postgres tests" step.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { createDb, type Db } from "@opentab/db";
import {
  contacts,
  orgMemberships,
  organisations,
  users,
} from "@opentab/db/schema";
import { DEMO_USER } from "@/lib/demo/data-pool";

const enabled = process.env.TENANCY_PG === "1";
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return holder.db;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

// In CI a skipped file would hide a dropped TENANCY_PG: fail instead.
it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

describe.skipIf(!enabled)("ensureDemoAccount on PostgreSQL", () => {
  let owner: ReturnType<typeof createDb>;
  let app: ReturnType<typeof createDb>;

  async function removeDemo() {
    const found = await owner
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, DEMO_USER.email));
    if (found.length === 0) return;
    const orgIds = (
      await owner
        .select({ orgId: orgMemberships.orgId })
        .from(orgMemberships)
        .where(
          inArray(
            orgMemberships.userId,
            found.map((u) => u.id),
          ),
        )
    ).map((m) => m.orgId);
    if (orgIds.length > 0) {
      await owner
        .delete(organisations)
        .where(inArray(organisations.id, orgIds));
    }
    await owner.delete(users).where(eq(users.email, DEMO_USER.email));
  }

  beforeAll(async () => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    vi.stubEnv("PUBLIC_REGISTRATION", "on");
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long");
    owner = createDb(process.env.DATABASE_URL!, { max: 2 });
    app = createDb(process.env.DATABASE_URL!, { max: 10 });
    holder.db = app as unknown as Db;
    await removeDemo();
  });

  afterAll(async () => {
    await removeDemo();
    vi.unstubAllEnvs();
    await app.$client.end({ timeout: 5 });
    await owner.$client.end({ timeout: 5 });
  });

  it("gives two first visits at once one user and one organisation", async () => {
    const { ensureDemoAccount } = await import("@/lib/demo");
    const { auth } = await import("@/lib/auth-server");

    const [a, b] = await Promise.all([
      ensureDemoAccount(auth),
      ensureDemoAccount(auth),
    ]);

    expect(a.orgId).toBe(b.orgId);
    const demoUsers = await owner
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, DEMO_USER.email));
    expect(demoUsers).toHaveLength(1);
    const memberships = await owner
      .select({ orgId: orgMemberships.orgId })
      .from(orgMemberships)
      .where(eq(orgMemberships.userId, demoUsers[0]!.id));
    expect(memberships).toEqual([{ orgId: a.orgId }]);

    // The sample data went in once: a third visit leaves it as it is.
    const before = await owner
      .select({ id: contacts.id })
      .from(contacts)
      .where(eq(contacts.orgId, a.orgId));
    expect(before.length).toBeGreaterThan(0);
    await ensureDemoAccount(auth);
    const after = await owner
      .select({ id: contacts.id })
      .from(contacts)
      .where(eq(contacts.orgId, a.orgId));
    expect(after).toHaveLength(before.length);
  }, 60_000);
});
