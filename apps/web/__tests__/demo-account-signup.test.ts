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
  account,
  oauthClient,
  oauthConsent,
  oauthAccessToken,
  organisations,
  orgMemberships,
  session,
  users,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";

const { holder } = vi.hoisted(() => ({ holder: { db: null as unknown } }));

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
vi.mock("../lib/demo/lock", () => ({
  withDemoLock: <T>(fn: () => Promise<T>) => fn(),
}));
vi.mock("../lib/demo/populate", () => ({
  populateOrgDemo: vi.fn(),
  clearOrgData: vi.fn(),
}));

import { DEMO_USER } from "@/lib/demo/data-pool";
import { populateOrgDemo } from "@/lib/demo/populate";

const NOW = new Date("2026-12-01T10:00:00Z");

let teardown: () => Promise<void>;
let db: Db;
let auth: typeof import("@/lib/auth-server").auth;
let ensureDemoAccount: typeof import("@/lib/demo").ensureDemoAccount;
let closeDemoAccount: typeof import("@/lib/demo").closeDemoAccount;
let checkDemoAddress: typeof import("@/lib/demo").checkDemoAddress;
let DEMO_ADDRESS_TAKEN: string;

const count = async (table: typeof users | typeof organisations) =>
  (await db.select().from(table)).length;

const demoRow = async () =>
  (await db.select().from(users).where(eq(users.email, DEMO_USER.email)))[0];

async function signUp(email: string, password: string, extra = {}) {
  return auth.api.signUpEmail({
    body: {
      email,
      password,
      name: "Someone",
      ...{ country: "GR", currency: "EUR", timeZone: "Europe/Athens" },
      ...extra,
    },
  });
}

beforeAll(async () => {
  const test = await createTestDb();
  db = test.db as unknown as Db;
  holder.db = test.db;
  teardown = test.teardown;
  vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-at-least-32-characters-long");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
  ({ auth } = await import("@/lib/auth-server"));
  ({ ensureDemoAccount, closeDemoAccount, checkDemoAddress } =
    await import("@/lib/demo"));
  ({ DEMO_ADDRESS_TAKEN } = await import("@/lib/demo/ensure"));
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await teardown();
});

describe("the demo address while the demo is off", () => {
  beforeEach(() => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "false");
  });

  it("cannot be signed up, and leaves nothing behind", async () => {
    await expect(
      signUp(DEMO_USER.email.toUpperCase(), "my-own-password-1"),
    ).rejects.toThrow();
    expect(await count(users)).toBe(0);
    expect(await count(organisations)).toBe(0);
    expect(await db.select().from(account)).toHaveLength(0);
  });

  it("does not stop other addresses", async () => {
    await expect(
      signUp("someone@example.com", "my-own-password-1"),
    ).resolves.toBeTruthy();
  });
});

describe("the demo address at the sign-up of a person", () => {
  /** A sign-up as a browser sends it, and what it gets back. */
  async function signUpOverHttp(email: string) {
    const response = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
        },
        body: JSON.stringify({
          email,
          password: "my-own-password-1",
          name: "Someone",
          country: "GR",
          currency: "EUR",
          timeZone: "Europe/Athens",
        }),
      }),
    );
    return { status: response.status, body: await response.json() };
  }

  it.each(["true", "false"])(
    "is refused like a taken address (demo %s)",
    async (enabled) => {
      vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", enabled);
      await db.delete(users);
      expect((await signUpOverHttp("taken@example.com")).status).toBe(200);
      const taken = await signUpOverHttp("taken@example.com");
      expect(await signUpOverHttp(DEMO_USER.email)).toEqual(taken);
      expect(await demoRow()).toBeUndefined();
    },
  );
});

describe("the demo account marker", () => {
  beforeEach(() => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
  });

  it("is set by the server, and a sign-up cannot set it", async () => {
    await signUp("marker@example.com", "my-own-password-1", { isDemo: true });
    const [row] = await db
      .select()
      .from(users)
      .where(eq(users.email, "marker@example.com"));
    expect(row!.isDemo).toBe(false);
  });

  it("is set on the demo user, and ensure sets the known password again", async () => {
    // The demo address already has an account with a different password.
    await signUp(DEMO_USER.email, "someone-elses-password");
    await ensureDemoAccount(auth);
    expect((await demoRow())!.isDemo).toBe(true);
    await expect(
      auth.api.signInEmail({
        body: { email: DEMO_USER.email, password: DEMO_USER.password },
      }),
    ).resolves.toBeTruthy();
    await expect(
      auth.api.signInEmail({
        body: { email: DEMO_USER.email, password: "someone-elses-password" },
      }),
    ).rejects.toThrow();
  });

  it("stays with the user when the address changes", async () => {
    const before = await demoRow();
    await db
      .update(users)
      .set({ email: "renamed@example.com" })
      .where(eq(users.id, before!.id));
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "false");
    await expect(
      auth.api.signInEmail({
        body: { email: "renamed@example.com", password: DEMO_USER.password },
      }),
    ).rejects.toThrow();
    await db
      .update(users)
      .set({ email: DEMO_USER.email })
      .where(eq(users.id, before!.id));
  });
});

describe("closing the demo account at start", () => {
  it("ends its sessions and tokens, and only its own", async () => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    const demo = (await demoRow())!;
    await signUp("real@example.com", "my-own-password-1");
    const [real] = await db
      .select()
      .from(users)
      .where(eq(users.email, "real@example.com"));
    await db.insert(oauthClient).values({
      id: "c1",
      clientId: "client-1",
      redirectUris: ["http://localhost/cb"],
    });
    for (const [n, id] of [
      [1, demo.id],
      [2, real!.id],
    ] as const) {
      await db.insert(session).values({
        id: `s${n}`,
        token: `t${n}`,
        userId: id,
        expiresAt: new Date(NOW.getTime() + 1e9),
        createdAt: NOW,
        updatedAt: NOW,
      });
      await db.insert(oauthConsent).values({
        id: `c${n}`,
        clientId: "client-1",
        userId: id,
        scopes: ["mcp:read"],
        createdAt: NOW,
        updatedAt: NOW,
      });
      await db.insert(oauthAccessToken).values({
        id: `a${n}`,
        token: `at${n}`,
        clientId: "client-1",
        userId: id,
        scopes: ["mcp:read"],
        createdAt: NOW,
        expiresAt: new Date(NOW.getTime() + 1e9),
      });
    }

    await closeDemoAccount(await auth.$context);
    expect(
      (await db.select().from(session)).filter((r) => r.userId === demo.id),
    ).not.toHaveLength(0);

    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "false");
    await closeDemoAccount(await auth.$context);
    const left = async (table: typeof session | typeof oauthConsent) =>
      (await db.select().from(table)).map((r) => r.userId);
    expect(await left(session)).not.toContain(demo.id);
    expect(await left(session)).toContain(real!.id);
    expect(await left(oauthConsent)).toEqual([real!.id]);
    expect(
      (await db.select().from(oauthAccessToken)).map((r) => r.userId),
    ).toEqual([real!.id]);
    expect(await db.select().from(orgMemberships)).not.toHaveLength(0);
  });
});

describe("an account that already holds the demo address", () => {
  const credentialHash = async (password: string) =>
    (await auth.$context).password.hash(password);

  /** An account at the demo address that was not made by the demo (no mark). */
  async function plantAccount(password: string) {
    await db.delete(users).where(eq(users.email, DEMO_USER.email));
    await db.insert(users).values({
      id: "planted",
      email: DEMO_USER.email,
      name: "Planted",
    });
    await db.insert(account).values({
      id: "planted-account",
      userId: "planted",
      accountId: "planted",
      providerId: "credential",
      password: await credentialHash(password),
    });
  }
  const planted = async () =>
    (await db.select().from(users).where(eq(users.id, "planted")))[0]!;
  const plantedHash = async () =>
    (await db.select().from(account).where(eq(account.userId, "planted")))[0]!
      .password;

  beforeEach(() => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
  });

  it("a leftover demo account (public password) is marked", async () => {
    await plantAccount(DEMO_USER.password);
    expect(await checkDemoAddress(await auth.$context)).toBe("demo");
    expect((await planted()).isDemo).toBe(true);
  });

  it("a leftover demo account is closed with the demo off", async () => {
    await plantAccount(DEMO_USER.password);
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "false");
    await closeDemoAccount(await auth.$context);
    expect((await planted()).isDemo).toBe(true);
    await expect(
      auth.api.signInEmail({
        body: { email: DEMO_USER.email, password: DEMO_USER.password },
      }),
    ).rejects.toThrow();
  });

  it("a real person is left alone, and the demo refuses to start", async () => {
    await plantAccount("a-real-persons-password");
    const before = await plantedHash();
    expect(await checkDemoAddress(await auth.$context)).toBe("taken");
    await expect(ensureDemoAccount(auth)).rejects.toThrow(DEMO_ADDRESS_TAKEN);
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "false");
    await closeDemoAccount(await auth.$context);
    expect((await planted()).isDemo).toBe(false);
    expect(await plantedHash()).toBe(before);
  });

  it("a failed filling leaves a marked organisation, and the next try repairs it", async () => {
    await db.delete(users).where(eq(users.email, DEMO_USER.email));
    vi.mocked(populateOrgDemo).mockRejectedValueOnce(new Error("boom"));
    await expect(ensureDemoAccount(auth)).rejects.toThrow("boom");
    const [org] = await db
      .select({ isDemo: organisations.isDemo })
      .from(organisations)
      .innerJoin(orgMemberships, eq(orgMemberships.orgId, organisations.id))
      .innerJoin(users, eq(users.id, orgMemberships.userId))
      .where(eq(users.email, DEMO_USER.email));
    expect(org!.isDemo).toBe(true);
    expect((await demoRow())!.isDemo).toBe(true);

    vi.mocked(populateOrgDemo).mockClear();
    await expect(ensureDemoAccount(auth)).resolves.toBeTruthy();
    expect(populateOrgDemo).toHaveBeenCalledTimes(1);
  });

  it("a demo user left without an organisation gets one, on the next visit", async () => {
    await db.delete(users).where(eq(users.email, DEMO_USER.email));
    await ensureDemoAccount(auth);
    // Stopped between the two inserts of the sign-up: the user stays alone.
    const user = (await demoRow())!;
    const [membership] = await db
      .select()
      .from(orgMemberships)
      .where(eq(orgMemberships.userId, user.id));
    await db.delete(orgMemberships).where(eq(orgMemberships.userId, user.id));
    await db
      .delete(organisations)
      .where(eq(organisations.id, membership!.orgId));

    const { orgId } = await ensureDemoAccount(auth);
    const [org] = await db
      .select()
      .from(organisations)
      .where(eq(organisations.id, orgId));
    expect(org).toMatchObject({ isDemo: true });
    const [again] = await db
      .select()
      .from(orgMemberships)
      .where(eq(orgMemberships.userId, user.id));
    expect(again).toMatchObject({ orgId, role: "owner" });
    expect(populateOrgDemo).toHaveBeenCalled();
    expect((await ensureDemoAccount(auth)).orgId).toBe(orgId);
  });
});
