import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { session as sessions } from "@opentab/db/schema";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));

const OLD_PASSWORD = "old-password-123";
const NEW_PASSWORD = "new-password-456";

describe("password change and sign-out", { timeout: 60_000 }, () => {
  let teardown: () => Promise<void>;

  beforeAll(async () => {
    const testDb = await createTestDb();
    dbHolder.current = testDb.db;
    teardown = testDb.teardown;
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await teardown();
  });

  async function setup(email: string) {
    const { auth } = await import("../lib/auth-server");
    await auth.api.signUpEmail({
      body: {
        name: "Test User",
        email,
        password: OLD_PASSWORD,
        ...{ country: "GR", currency: "EUR", timeZone: "Europe/Athens" },
      },
    });
    const signIn = async () => {
      const res = await auth.api.signInEmail({
        body: { email, password: OLD_PASSWORD },
        asResponse: true,
      });
      return new Headers({
        cookie: res.headers
          .getSetCookie()
          .map((c) => c.split(";")[0])
          .join("; "),
      });
    };
    const first = await signIn();
    const second = await signIn();
    const userId = (await auth.api.getSession({ headers: first }))!.user.id;
    return { auth, first, second, userId };
  }

  const countSessions = (userId: string) =>
    dbHolder.current.select().from(sessions).where(eq(sessions.userId, userId));

  it("changing the password ends the other sessions and keeps this one", async () => {
    const { auth, first, second, userId } = await setup("change@example.com");

    const res = await auth.api.changePassword({
      headers: first,
      body: {
        currentPassword: OLD_PASSWORD,
        newPassword: NEW_PASSWORD,
        revokeOtherSessions: true,
      },
      asResponse: true,
    });
    expect(res.ok).toBe(true);
    const fresh = new Headers({
      cookie: res.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; "),
    });

    expect(await auth.api.getSession({ headers: second })).toBeNull();
    expect(await auth.api.getSession({ headers: first })).toBeNull();
    expect((await auth.api.getSession({ headers: fresh }))?.user.email).toBe(
      "change@example.com",
    );
    expect(await countSessions(userId)).toHaveLength(1);

    const signedIn = await auth.api.signInEmail({
      body: { email: "change@example.com", password: NEW_PASSWORD },
    });
    expect(signedIn.user.email).toBe("change@example.com");
  });

  it("a wrong current password changes nothing and ends nothing", async () => {
    const { auth, first, second, userId } = await setup("wrong@example.com");

    await expect(
      auth.api.changePassword({
        headers: first,
        body: {
          currentPassword: "not-the-password",
          newPassword: NEW_PASSWORD,
          revokeOtherSessions: true,
        },
      }),
    ).rejects.toThrow();

    expect(await countSessions(userId)).toHaveLength(3);
    expect((await auth.api.getSession({ headers: first }))?.user.id).toBe(
      userId,
    );
    expect((await auth.api.getSession({ headers: second }))?.user.id).toBe(
      userId,
    );
    const signedIn = await auth.api.signInEmail({
      body: { email: "wrong@example.com", password: OLD_PASSWORD },
    });
    expect(signedIn.user.id).toBe(userId);
  });

  it("signing out ends that session at once", async () => {
    const { auth, first, second, userId } = await setup("signout@example.com");

    await auth.api.signOut({ headers: first });

    expect(await auth.api.getSession({ headers: first })).toBeNull();
    expect((await auth.api.getSession({ headers: second }))?.user.id).toBe(
      userId,
    );
    expect(await countSessions(userId)).toHaveLength(2);
  });
});
