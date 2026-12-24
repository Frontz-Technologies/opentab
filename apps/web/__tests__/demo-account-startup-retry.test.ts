import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  account,
  oauthClient,
  oauthConsent,
  organisations,
  orgMemberships,
  session,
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
vi.mock("../lib/demo/populate", () => ({
  populateOrgDemo: vi.fn(),
  clearOrgData: vi.fn(),
}));

import { DEMO_USER } from "@/lib/demo/data-pool";
import { MCP_SCOPE } from "@/lib/mcp/auth-plugins";

const REAL_PASSWORD = "a-real-persons-password";
const NOW = new Date("2026-12-01T10:00:00Z");

let teardown: () => Promise<void>;
let db: Db;

/** A fresh copy of the server modules: what one more process holds. */
async function startProcess() {
  vi.resetModules();
  const { auth } = await import("@/lib/auth-server");
  const demo = await import("@/lib/demo");
  const { checkAccess } = await import("@/lib/mcp/access");
  const { getSession } = await import("@/lib/session");
  return { auth, ...demo, checkAccess, getSession };
}
type ServerProcess = Awaited<ReturnType<typeof startProcess>>;

/** The start of a process whose first lookup of the demo address fails. */
async function failedStart(proc: ServerProcess) {
  const ctx = await proc.auth.$context;
  const broken = {
    ...ctx,
    internalAdapter: {
      ...ctx.internalAdapter,
      findUserByEmail: vi.fn().mockRejectedValue(new Error("db down")),
    },
  };
  await expect(proc.closeDemoAccount(broken as never)).rejects.toThrow();
}

async function plantAccount(
  proc: ServerProcess,
  id: string,
  email: string,
  password: string,
) {
  await db.insert(users).values({ id, email, name: id });
  await db.insert(account).values({
    id: `${id}-account`,
    userId: id,
    accountId: id,
    providerId: "credential",
    password: await (await proc.auth.$context).password.hash(password),
  });
  const orgId = randomUUID();
  await db.insert(organisations).values({ id: orgId, name: id, slug: id });
  await db.insert(orgMemberships).values({ orgId, userId: id, role: "owner" });
  await db.insert(session).values({
    id: `${id}-session`,
    token: `${id}-token`,
    userId: id,
    expiresAt: new Date(NOW.getTime() + 1e9),
    createdAt: NOW,
    updatedAt: NOW,
  });
  await db.insert(oauthConsent).values({
    id: `${id}-consent`,
    clientId: "client-1",
    userId: id,
    scopes: [MCP_SCOPE],
    createdAt: NOW,
    updatedAt: NOW,
  });
}

async function signIn(proc: ServerProcess, email: string, password: string) {
  const res = await proc.auth.api.signInEmail({
    body: { email, password },
    asResponse: true,
  });
  if (!res.ok) throw new Error(`sign-in refused: ${res.status}`);
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

const isDemoEmail = (email: string) => email === DEMO_USER.email;
const claims = (sub: string) => ({
  sub,
  azp: "client-1",
  iat: NOW.getTime() / 1000 + 60,
});
const row = async (id: string) =>
  (await db.select().from(users).where(eq(users.id, id)))[0]!;
const sessionsOf = async (id: string) =>
  (await db.select().from(session)).filter((s) => s.userId === id);

beforeAll(async () => {
  const test = await createTestDb();
  db = test.db as unknown as Db;
  holder.db = test.db;
  teardown = test.teardown;
  vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
  vi.stubEnv("EMAIL_SMTP_HOST", "smtp.example.com");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await teardown();
});

beforeEach(async () => {
  vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "false");
  sendEmailMock.mockClear();
  cookie.value = "";
  await db.delete(users);
  await db.delete(organisations);
  await db.delete(oauthClient);
  await db.insert(oauthClient).values({
    id: "c1",
    clientId: "client-1",
    redirectUris: ["http://localhost/cb"],
  });
});

describe("the demo address when the check at start failed", () => {
  it("closes a leftover demo account once the database is back, and lets a real person in", async () => {
    const proc = await startProcess();
    await plantAccount(proc, "leftover", DEMO_USER.email, DEMO_USER.password);
    await failedStart(proc);

    expect((await row("leftover")).isDemo).toBe(false);
    await expect(
      signIn(proc, DEMO_USER.email, DEMO_USER.password),
    ).rejects.toThrow();
    expect((await row("leftover")).isDemo).toBe(true);
    expect(await sessionsOf("leftover")).toHaveLength(0);
    expect(await db.select().from(oauthConsent)).toHaveLength(0);
  });

  it("a real person at the address gets in as soon as the check succeeds", async () => {
    const proc = await startProcess();
    await plantAccount(proc, "owner", DEMO_USER.email, REAL_PASSWORD);
    await failedStart(proc);

    await expect(
      signIn(proc, DEMO_USER.email, REAL_PASSWORD),
    ).resolves.toBeTruthy();
    expect((await row("owner")).isDemo).toBe(false);
    expect(await sessionsOf("owner")).not.toHaveLength(0);
  });

  it("refuses the account while the check keeps failing, and no other user", async () => {
    const proc = await startProcess();
    await plantAccount(proc, "owner", DEMO_USER.email, REAL_PASSWORD);
    await plantAccount(proc, "other", "other@example.com", REAL_PASSWORD);
    await failedStart(proc);
    const ctx = await proc.auth.$context;
    const find = ctx.internalAdapter.findUserByEmail.bind(ctx.internalAdapter);
    const lookup = vi.spyOn(ctx.internalAdapter, "findUserByEmail");
    const demoLookups = () =>
      lookup.mock.calls.filter(([email]) => isDemoEmail(email)).length;

    await expect(
      signIn(proc, "other@example.com", REAL_PASSWORD),
    ).resolves.toBeTruthy();
    expect(demoLookups()).toBe(0);

    // Sign-in finds the account (call 1); the check then fails (call 2).
    lookup
      .mockImplementationOnce((...args) => find(...args))
      .mockRejectedValueOnce(new Error("db down"));
    await expect(
      signIn(proc, DEMO_USER.email, REAL_PASSWORD),
    ).rejects.toThrow();
    expect(demoLookups()).toBe(2);

    lookup.mockRestore();
    await expect(
      signIn(proc, DEMO_USER.email, REAL_PASSWORD),
    ).resolves.toBeTruthy();
  });

  it("asks the database once for requests that arrive together, and not again once it worked", async () => {
    const proc = await startProcess();
    await plantAccount(proc, "owner", DEMO_USER.email, REAL_PASSWORD);
    await failedStart(proc);
    const ctx = await proc.auth.$context;
    const lookup = vi.spyOn(ctx.internalAdapter, "findUserByEmail");

    const [a, b, c] = await Promise.all([
      proc.isDemoUserClosed("owner", db),
      proc.isDemoUserClosed("owner", db),
      proc.isDemoUserClosed("owner", db),
    ]);
    expect([a, b, c]).toEqual([false, false, false]);
    expect(lookup).toHaveBeenCalledTimes(1);
    await proc.isDemoUserClosed("owner", db);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("stops an existing session and an MCP token of the leftover account", async () => {
    const proc = await startProcess();
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    await plantAccount(proc, "leftover", DEMO_USER.email, DEMO_USER.password);
    const cookieOfLeftover = await signIn(
      proc,
      DEMO_USER.email,
      DEMO_USER.password,
    );
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "false");
    await failedStart(proc);
    await db.insert(oauthConsent).values({
      id: "again",
      clientId: "client-1",
      userId: "leftover",
      scopes: [MCP_SCOPE],
      createdAt: NOW,
      updatedAt: NOW,
    });

    cookie.value = cookieOfLeftover;
    expect(await proc.getSession()).toBeNull();
    expect(await proc.checkAccess(claims("leftover"), db)).toMatchObject({
      ok: false,
      status: 401,
    });
  });

  it("lets a real owner's session and MCP token through once the check worked", async () => {
    const proc = await startProcess();
    await plantAccount(proc, "owner", DEMO_USER.email, REAL_PASSWORD);
    await failedStart(proc);
    const ownerCookie = await signIn(proc, DEMO_USER.email, REAL_PASSWORD);

    cookie.value = ownerCookie;
    expect((await proc.getSession())?.user.email).toBe(DEMO_USER.email);
    expect(await proc.checkAccess(claims("owner"), db)).toMatchObject({
      ok: true,
    });
  });

  it("sends a password reset to a real owner only once the check worked, and none to the leftover", async () => {
    const proc = await startProcess();
    await plantAccount(proc, "owner", DEMO_USER.email, REAL_PASSWORD);
    await failedStart(proc);
    await proc.auth.api.requestPasswordReset({
      body: { email: DEMO_USER.email, redirectTo: "http://localhost:3000/r" },
    });
    expect(sendEmailMock).toHaveBeenCalledTimes(1);

    sendEmailMock.mockClear();
    await db.delete(users);
    const other = await startProcess();
    await plantAccount(other, "leftover", DEMO_USER.email, DEMO_USER.password);
    await failedStart(other);
    await other.auth.api.requestPasswordReset({
      body: { email: DEMO_USER.email, redirectTo: "http://localhost:3000/r" },
    });
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("another process that started well has marked the account: this one refuses it without asking", async () => {
    const failed = await startProcess();
    await plantAccount(failed, "leftover", DEMO_USER.email, DEMO_USER.password);
    await failedStart(failed);
    const healthy = await startProcess();
    await healthy.closeDemoAccount(await healthy.auth.$context);
    expect((await row("leftover")).isDemo).toBe(true);

    const lookup = vi.spyOn(
      (await failed.auth.$context).internalAdapter,
      "findUserByEmail",
    );
    expect(await failed.isDemoUserClosed("leftover", db)).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("changes nothing while the demo is on", async () => {
    const proc = await startProcess();
    await plantAccount(proc, "owner", DEMO_USER.email, REAL_PASSWORD);
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    const lookup = vi.spyOn(
      (await proc.auth.$context).internalAdapter,
      "findUserByEmail",
    );
    expect(await proc.isDemoUserClosed("owner", db)).toBe(false);
    expect(
      await proc.isDemoAccountClosed({ isDemo: false, email: DEMO_USER.email }),
    ).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });
});
