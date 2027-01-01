import { createTestDb } from "@opentab/db/test-utils";
import { orgMemberships, users } from "@opentab/db/schema";
import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;
const holder = vi.hoisted(() => ({ db: null as TestDb["db"] | null }));
const sendMail = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ messageId: "test" }),
);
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
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

const origin = "https://books.example.com";

async function registration(flag: "off" | "on") {
  vi.resetModules();
  vi.stubEnv("APP_URL", origin);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://build.example.com");
  vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long");
  vi.stubEnv("PUBLIC_REGISTRATION", flag);
  vi.stubEnv("EMAIL_SMTP_HOST", "smtp.example.com");
  vi.stubEnv("EMAIL_SMTP_PORT", "587");
  vi.stubEnv("EMAIL_SMTP_USER", "test-user");
  vi.stubEnv("EMAIL_SMTP_PASSWORD", "test-password");
  vi.stubEnv("EMAIL_FROM_ADDRESS", "mail@example.com");
  const { POST, GET } = await import("@/app/api/auth/[...all]/route");
  const { auth } = await import("@/lib/auth-server");
  return {
    auth,
    token: () => GET(new Request(`${origin}/api/auth/token`)),
    signup: (email: string) =>
      POST(
        new Request(`${origin}/api/auth/sign-up/email`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: origin },
          body: JSON.stringify({
            email,
            name: "Public Signup",
            password: "example-password",
            country: "GR",
            currency: "EUR",
            timeZone: "Europe/Athens",
          }),
        }),
      ),
  };
}

describe("public registration", { timeout: 30_000 }, () => {
  let testDb: TestDb;

  beforeAll(async () => {
    testDb = await createTestDb();
    holder.db = testDb.db;
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => testDb?.teardown());

  it("blocks public signup while allowing the operator to provision an owner", async () => {
    const { auth, signup } = await registration("off");
    const publicEmail = "blocked@example.com";
    expect((await signup(publicEmail)).status).toBe(404);
    expect(
      await testDb.db.select().from(users).where(eq(users.email, publicEmail)),
    ).toEqual([]);

    const result = await auth.api.signUpEmail({
      body: {
        email: "owner@example.com",
        name: "Operator Provisioned",
        password: "example-password",
        ...{ country: "GR", currency: "EUR", timeZone: "Europe/Athens" },
      },
    });
    const [membership] = await testDb.db
      .select()
      .from(orgMemberships)
      .where(eq(orgMemberships.userId, result.user.id));
    expect(membership?.role).toBe("owner");

    await auth.api.requestPasswordReset({
      body: { email: result.user.email, redirectTo: "/reset-password" },
    });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: result.user.email,
        text: expect.stringMatching(
          /https:\/\/books\.example\.com\/api\/auth\/reset-password\/[^?\s]+\?callbackURL=%2Freset-password/,
        ),
      }),
    );
  });

  it("allows public signup when explicitly enabled", async () => {
    const { signup } = await registration("on");
    const email = "open@example.com";
    expect((await signup(email)).status).toBe(200);
    const [user] = await testDb.db
      .select()
      .from(users)
      .where(eq(users.email, email));
    expect(user?.email).toBe(email);
  });

  it("keeps the MCP-disabled token path off while registration is closed", async () => {
    vi.stubEnv("FEATURE_MCP", "on");
    const { token } = await registration("off");
    expect((await token()).status).toBe(404);
  });
});
