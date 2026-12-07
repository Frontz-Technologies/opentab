import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { session as sessions } from "@opentab/db/schema";

const { dbHolder, ctx } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  ctx: { headers: new Headers(), cookies: new Map<string, string>() },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: async () => ({ user: {} }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => ctx.headers,
  cookies: async () => ({
    set: (name: string, value: string) => ctx.cookies.set(name, value),
  }),
}));

const OLD_PASSWORD = "old-password-123";
const NEW_PASSWORD = "new-password-456";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

describe("changePassword action", { timeout: 60_000 }, () => {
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
      body: { name: "Test User", email, password: OLD_PASSWORD },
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
    ctx.headers = first;
    ctx.cookies.clear();
    return { auth, first, second, userId };
  }

  const countSessions = (userId: string) =>
    dbHolder.current.select().from(sessions).where(eq(sessions.userId, userId));

  it("ends the other sessions and signs this browser in again", async () => {
    const { auth, first, second, userId } = await setup("a@example.com");
    const { changePassword } =
      await import("../app/(app)/settings/account/actions");

    const result = await changePassword(
      form({
        currentPassword: OLD_PASSWORD,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      }),
    );
    expect(result).toEqual({ success: true });

    expect(await auth.api.getSession({ headers: second })).toBeNull();
    expect(await auth.api.getSession({ headers: first })).toBeNull();
    // Only the session made by the change is left. The browser gets its
    // cookie through the next-cookies plugin (checked below, run by Next).
    expect(await countSessions(userId)).toHaveLength(1);
  });

  it("lets server actions set the new session cookie", async () => {
    const { auth } = await import("../lib/auth-server");
    const plugins = auth.options.plugins ?? [];
    // The plugin copies the new cookie into the browser's response. It must be
    // last, and the only one, so the /api/auth routes behave as before.
    expect(plugins.map((p) => p.id)).toEqual(["next-cookies"]);
  });

  it("a wrong current password changes nothing and ends nothing", async () => {
    const { auth, first, second, userId } = await setup("b@example.com");
    const { changePassword } =
      await import("../app/(app)/settings/account/actions");

    const result = await changePassword(
      form({
        currentPassword: "not-the-password",
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      }),
    );
    expect(result).toEqual({ success: false, error: "wrongPassword" });

    expect(await countSessions(userId)).toHaveLength(3);
    expect((await auth.api.getSession({ headers: first }))?.user.id).toBe(
      userId,
    );
    expect((await auth.api.getSession({ headers: second }))?.user.id).toBe(
      userId,
    );
    const signedIn = await auth.api.signInEmail({
      body: { email: "b@example.com", password: OLD_PASSWORD },
    });
    expect(signedIn.user.id).toBe(userId);
  });
});
