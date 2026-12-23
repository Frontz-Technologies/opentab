import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb, asRole, resetRole } from "@opentab/db/test-utils";
import { organisations, orgMemberships, users } from "@opentab/db/schema";
import { eq, sql } from "drizzle-orm";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;
const holder = vi.hoisted(() => ({ db: null as TestDb["db"] | null }));
vi.mock("@/lib/db", () => ({
  get db() {
    return holder.db;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return holder.db;
  },
}));

describe("sign-up as the app role", { timeout: 30_000 }, () => {
  let testDb: TestDb;

  beforeAll(async () => {
    testDb = await createTestDb();
    holder.db = testDb.db;
    vi.stubEnv("APP_URL", "https://books.example.com");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://build.example.com");
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long");
    vi.stubEnv("PUBLIC_REGISTRATION", "on");
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await testDb?.teardown();
  });

  it("creates the owner's organisation and membership", async () => {
    const { auth } = await import("@/lib/auth-server");
    await asRole(testDb.db, "opentab_app");
    let result;
    try {
      result = await auth.api.signUpEmail({
        body: {
          email: "tenant-signup@example.com",
          name: "New Person",
          password: "example-password",
        },
      });
    } finally {
      await resetRole(testDb.db);
    }

    const orgs = await testDb.db.select().from(organisations);
    expect(orgs.map((o) => o.name)).toEqual(["New Person's Company"]);
    const members = await testDb.db
      .select()
      .from(orgMemberships)
      .where(eq(orgMemberships.userId, result.user.id));
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ orgId: orgs[0].id, role: "owner" });
    expect(members[0].acceptedAt).not.toBeNull();
  });

  it("leaves no user behind when the organisation cannot be created", async () => {
    const { auth } = await import("@/lib/auth-server");
    const body = {
      email: "fail-signup@example.com",
      name: "Fail Person",
      password: "example-password",
    };
    await testDb.db.execute(
      sql`revoke insert on org_membership from opentab_app`,
    );
    try {
      await asRole(testDb.db, "opentab_app");
      await expect(auth.api.signUpEmail({ body })).rejects.toThrow();
    } finally {
      await resetRole(testDb.db);
    }
    expect(
      await testDb.db.select().from(users).where(eq(users.email, body.email)),
    ).toHaveLength(0);
    const orgs = await testDb.db.select().from(organisations);
    expect(orgs.map((o) => o.name)).not.toContain("Fail Person's Company");

    await testDb.db.execute(sql`grant insert on org_membership to opentab_app`);
    try {
      await asRole(testDb.db, "opentab_app");
      await expect(auth.api.signUpEmail({ body })).resolves.toMatchObject({
        user: { email: body.email },
      });
    } finally {
      await resetRole(testDb.db);
    }
  });
});
