import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  oauthClient,
  oauthConsent,
  organisations,
  orgMemberships,
  users,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";

const { holder, sendEmailMock, cookie } = vi.hoisted(() => ({
  holder: { db: null as unknown },
  sendEmailMock: vi.fn(),
  cookie: { value: "" },
}));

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
vi.mock("../lib/email/transport", () => ({ sendEmail: sendEmailMock }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: cookie.value }),
}));

import { DEMO_USER } from "@/lib/demo/data-pool";
import { MCP_SCOPE } from "@/lib/mcp/auth-plugins";

const PASSWORD = "other-password-123";
const NOW = new Date("2026-12-01T10:00:00Z");

let teardown: () => Promise<void>;
let db: Db;
let auth: typeof import("@/lib/auth-server").auth;
let checkAccess: typeof import("@/lib/mcp/access").checkAccess;
let getSession: typeof import("@/lib/session").getSession;

async function signIn(email: string, password: string) {
  const res = await auth.api.signInEmail({
    body: { email, password },
    asResponse: true,
  });
  if (!res.ok) throw new Error(`sign-in refused: ${res.status}`);
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

async function userId(email: string) {
  const [row] = await db.select().from(users).where(eq(users.email, email));
  return row!.id;
}

async function consentFor(id: string) {
  await db.insert(oauthConsent).values({
    id: `consent-${id}`,
    clientId: "client-1",
    userId: id,
    scopes: [MCP_SCOPE],
    createdAt: NOW,
    updatedAt: NOW,
  });
}

const claims = (sub: string) => ({
  sub,
  azp: "client-1",
  iat: NOW.getTime() / 1000 + 60,
});

describe("the demo account works only while the demo is on", () => {
  let demoSession: string;
  let demoId: string;
  let otherId: string;
  let otherSession: string;

  beforeAll(async () => {
    const test = await createTestDb();
    db = test.db as unknown as Db;
    holder.db = test.db;
    teardown = test.teardown;
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    vi.stubEnv("EMAIL_SMTP_HOST", "smtp.example.com");
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    ({ auth } = await import("@/lib/auth-server"));
    ({ checkAccess } = await import("@/lib/mcp/access"));
    ({ getSession } = await import("@/lib/session"));

    await auth.api.signUpEmail({
      body: {
        email: DEMO_USER.email,
        name: "Demo",
        password: DEMO_USER.password,
      },
    });
    await auth.api.signUpEmail({
      body: { email: "real@example.com", name: "Real", password: PASSWORD },
    });
    demoId = await userId(DEMO_USER.email);
    otherId = await userId("real@example.com");
    // A real user whose organisation holds sample data.
    const [member] = await db
      .select()
      .from(orgMemberships)
      .where(eq(orgMemberships.userId, otherId));
    await db
      .update(organisations)
      .set({ isDemo: true })
      .where(eq(organisations.id, member!.orgId));
    await db.insert(oauthClient).values({
      id: "c1",
      clientId: "client-1",
      redirectUris: ["http://localhost/cb"],
    });
    await consentFor(demoId);
    await consentFor(otherId);
    demoSession = await signIn(DEMO_USER.email, DEMO_USER.password);
    otherSession = await signIn("real@example.com", PASSWORD);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await teardown();
  });

  beforeEach(() => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    sendEmailMock.mockClear();
  });

  it("works as before while the demo is on", async () => {
    cookie.value = demoSession;
    expect((await getSession())?.user.email).toBe(DEMO_USER.email);
    expect(await checkAccess(claims(demoId), db)).toMatchObject({ ok: true });
    await auth.api.requestPasswordReset({
      body: { email: DEMO_USER.email, redirectTo: "http://localhost:3000/r" },
    });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    await expect(
      signIn(DEMO_USER.email, DEMO_USER.password),
    ).resolves.toBeTruthy();
  });

  describe("with the demo off", () => {
    beforeEach(() => {
      vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "false");
    });

    it("refuses a password sign-in", async () => {
      await expect(
        signIn(DEMO_USER.email, DEMO_USER.password),
      ).rejects.toThrow();
      await expect(
        signIn(DEMO_USER.email.toUpperCase(), DEMO_USER.password),
      ).rejects.toThrow();
    });

    it("sends no password reset for the account", async () => {
      await auth.api.requestPasswordReset({
        body: { email: DEMO_USER.email, redirectTo: "http://localhost:3000/r" },
      });
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("stops an existing session at the next request", async () => {
      cookie.value = demoSession;
      expect(await getSession()).toBeNull();
    });

    it("stops an MCP token at the next request", async () => {
      expect(await checkAccess(claims(demoId), db)).toMatchObject({
        ok: false,
        status: 401,
      });
    });

    it("leaves a real user in an organisation with sample data alone", async () => {
      cookie.value = otherSession;
      expect((await getSession())?.org.isDemo).toBe(true);
      expect(await checkAccess(claims(otherId), db)).toMatchObject({
        ok: true,
      });
      await expect(signIn("real@example.com", PASSWORD)).resolves.toBeTruthy();
      await auth.api.requestPasswordReset({
        body: {
          email: "real@example.com",
          redirectTo: "http://localhost:3000/r",
        },
      });
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
    });
  });

  it("works again when the demo is turned back on", async () => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    cookie.value = demoSession;
    expect((await getSession())?.user.email).toBe(DEMO_USER.email);
    expect(await checkAccess(claims(demoId), db)).toMatchObject({ ok: true });
    await expect(
      signIn(DEMO_USER.email, DEMO_USER.password),
    ).resolves.toBeTruthy();
  });
});
