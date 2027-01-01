import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { session as sessions, users } from "@opentab/db/schema";

const { dbHolder, sendEmailMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  sendEmailMock: vi.fn(),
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
vi.mock("../lib/email/transport", () => ({ sendEmail: sendEmailMock }));

const EMAIL = "reset-user@example.com";
const OLD_PASSWORD = "old-password-123";
const NEW_PASSWORD = "new-password-456";

describe("password reset", { timeout: 60_000 }, () => {
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    const testDb = await createTestDb();
    dbHolder.current = testDb.db;
    cleanup = testDb.teardown;
    vi.stubEnv("EMAIL_SMTP_HOST", "smtp.example.com");
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await cleanup();
  });

  it("ends every session of the user and accepts the new password", async () => {
    const { auth } = await import("../lib/auth-server");

    await auth.api.signUpEmail({
      body: {
        name: "Reset User",
        email: EMAIL,
        password: OLD_PASSWORD,
        ...{ country: "GR", currency: "EUR", timeZone: "Europe/Athens" },
      },
    });
    const signIn = await auth.api.signInEmail({
      body: { email: EMAIL, password: OLD_PASSWORD },
      asResponse: true,
    });
    const cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const headers = new Headers({ cookie });
    expect((await auth.api.getSession({ headers }))?.user.email).toBe(EMAIL);
    const [user] = await dbHolder.current.select().from(users).limit(1);
    const userId = user!.id;
    const before = await dbHolder.current
      .select()
      .from(sessions)
      .where(eq(sessions.userId, userId));
    expect(before.length).toBeGreaterThanOrEqual(2);

    await auth.api.requestPasswordReset({
      body: { email: EMAIL, redirectTo: "http://localhost:3000/reset" },
    });
    const text: string = sendEmailMock.mock.calls[0]![0].text;
    const url = text.match(/https?:\/\/\S+/)![0];
    const token = new URL(url).pathname.split("/").pop()!;

    await auth.api.resetPassword({
      body: { newPassword: NEW_PASSWORD, token },
    });

    const after = await dbHolder.current
      .select()
      .from(sessions)
      .where(eq(sessions.userId, userId));
    expect(after).toHaveLength(0);
    expect(await auth.api.getSession({ headers })).toBeNull();

    const signedIn = await auth.api.signInEmail({
      body: { email: EMAIL, password: NEW_PASSWORD },
    });
    expect(signedIn.user.email).toBe(EMAIL);
    await expect(
      auth.api.signInEmail({ body: { email: EMAIL, password: OLD_PASSWORD } }),
    ).rejects.toThrow();
  });
});
