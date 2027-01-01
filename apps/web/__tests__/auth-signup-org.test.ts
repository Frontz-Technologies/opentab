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
          ...{ country: "GR", currency: "USD", timeZone: "Europe/Athens" },
        },
      });
    } finally {
      await resetRole(testDb.db);
    }

    const orgs = await testDb.db.select().from(organisations);
    expect(orgs.map((o) => o.name)).toEqual(["New Person's Company"]);
    expect(orgs[0]).toMatchObject({
      countryCode: "GR",
      defaultCurrency: "USD",
      timeZone: "Europe/Athens",
    });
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
      country: "DK",
      currency: "EUR",
      timeZone: "Europe/Copenhagen",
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

  const signUp = async (email: string, company: Record<string, string>) => {
    const { auth } = await import("@/lib/auth-server");
    await asRole(testDb.db, "opentab_app");
    try {
      return await auth.api.signUpEmail({
        body: {
          email,
          name: email,
          password: "example-password",
          ...company,
        },
      });
    } finally {
      await resetRole(testDb.db);
    }
  };

  it("keeps the chosen currency whatever the country suggests", async () => {
    await signUp("dk@example.com", {
      country: "DK",
      currency: "EUR",
      timeZone: "UTC",
    });
    const [org] = await testDb.db
      .select()
      .from(organisations)
      .where(eq(organisations.name, "dk@example.com's Company"));
    expect(org).toMatchObject({ countryCode: "DK", defaultCurrency: "EUR" });
  });

  it.each([
    ["without a country", { currency: "EUR" }],
    ["without a currency", { country: "GR" }],
    ["without a time zone", { country: "GR", currency: "EUR" }],
    [
      "with an unknown time zone",
      { country: "GR", currency: "EUR", timeZone: "+02:00" },
    ],
    [
      "with an unknown country",
      { country: "XX", currency: "EUR", timeZone: "UTC" },
    ],
  ])("refuses a sign-up %s and leaves no user", async (label, company) => {
    const email = `${label.replaceAll(" ", "-")}@example.com`;
    await expect(signUp(email, company)).rejects.toMatchObject({
      body: { code: "COMPANY_REQUIRED" },
    });
    expect(
      await testDb.db.select().from(users).where(eq(users.email, email)),
    ).toHaveLength(0);
  });
});
