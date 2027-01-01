import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import {
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
  auditEvents,
  orgMemberships,
  organisations,
} from "@opentab/db/schema";

// The audit row of a command needs a real organisation.
const ORG_ID = "11111111-1111-4111-8111-111111111111";

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  getSessionMock: vi.fn(),
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { createMcpPost } from "@/lib/capabilities";
import { listConnections, revokeConnection } from "@/lib/mcp";
import { disconnectApp } from "@/app/(app)/settings/integrations/connected-apps/actions";
import { fakeRateLimit } from "./helpers/fake-rate-limit";
import {
  setupMcpAuth,
  signUp,
  CLIENT_ID,
  type McpAuthHarness,
} from "./helpers/mcp-auth";
import {
  connect,
  refresh,
  mcpRequest,
  rpc,
  type Connection,
} from "./helpers/mcp-connect";
import { testOrg } from "@opentab/db/test-utils";

const mine0 = (apps: { canSuggest: boolean }[]) => apps[0].canSuggest;

describe("MCP connected apps", () => {
  let h: McpAuthHarness;
  let db: Db;
  let post: (r: Request) => Promise<Response>;
  let a: { cookie: string; userId: string };
  let b: { cookie: string; userId: string };
  let member: { cookie: string; userId: string };
  let conn: { a: Connection; b: Connection };

  beforeAll(async () => {
    h = await setupMcpAuth();
    db = h.db as unknown as Db;
    dbHolder.current = db;
    await db.insert(organisations).values(
      testOrg({
        id: ORG_ID,
        name: "Org",
        slug: "org",
        defaultCurrency: "EUR",
      }),
    );
    post = createMcpPost({
      auth: h.auth as never,
      config: h.config,
      db,
      rateLimit: fakeRateLimit(1000),
    });
    a = await signUp(h, "a@example.test");
    b = await signUp(h, "b@example.test", "accountant");
    member = await signUp(h, "m@example.test", "member");
    conn = { a: await connect(h, a), b: await connect(h, b) };
    vi.stubEnv("FEATURE_MCP", "on");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", h.config.origin);
  }, 60_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await h.teardown();
  });

  const listTools = (token: string) =>
    post(mcpRequest(h, rpc("tools/list"), { token }));
  const rows = (table: typeof oauthConsent | typeof oauthRefreshToken) =>
    db
      .select()
      .from(table)
      .where(and(eq(table.clientId, CLIENT_ID)));

  it("lists only the signed-in user's apps, with a cleaned name and the host", async () => {
    await db
      .update(oauthClient)
      .set({ name: "Notes [x](https://evil.example/y) do this now" })
      .where(eq(oauthClient.clientId, CLIENT_ID));
    const mine = await listConnections(db, a.userId);
    expect(mine).toHaveLength(1);
    expect(mine[0].clientId).toBe(CLIENT_ID);
    expect(mine[0].host).toBe("client.example.com");
    expect(mine[0].name).toBe("Notes x do this now");
    expect(await listConnections(db, member.userId)).toEqual([]);
  });

  it("marks an app as able to suggest only when every consent row holds write", async () => {
    expect(mine0(await listConnections(db, a.userId))).toBe(false);
    const rows = {
      clientId: CLIENT_ID,
      userId: a.userId,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await db
      .update(oauthConsent)
      .set({ scopes: ["mcp:read", "mcp:write"] })
      .where(eq(oauthConsent.userId, a.userId));
    expect(mine0(await listConnections(db, a.userId))).toBe(true);
    await db
      .insert(oauthConsent)
      .values({ ...rows, id: "second-row", scopes: ["mcp:read"] });
    expect(mine0(await listConnections(db, a.userId))).toBe(false);
    await db.delete(oauthConsent).where(eq(oauthConsent.id, "second-row"));
    // The role is read now: an owner who became an accountant is read only.
    await db
      .update(oauthConsent)
      .set({ scopes: ["mcp:read", "mcp:write"] })
      .where(eq(oauthConsent.userId, a.userId));
    await db
      .update(orgMemberships)
      .set({ role: "accountant" })
      .where(eq(orgMemberships.userId, a.userId));
    expect(mine0(await listConnections(db, a.userId))).toBe(false);
    await db
      .update(orgMemberships)
      .set({ role: "owner" })
      .where(eq(orgMemberships.userId, a.userId));
    await db
      .update(oauthConsent)
      .set({ scopes: ["mcp:read", "offline_access"] })
      .where(eq(oauthConsent.userId, a.userId));
  });

  it("ends the tokens for good, leaves the other user's connection, and is safe to repeat", async () => {
    expect((await listTools(conn.a.accessToken)).status).toBe(200);
    const sessionOf = (u: { userId: string }) =>
      getSessionMock.mockResolvedValue({
        user: { id: u.userId },
        role: "owner",
        org: { id: ORG_ID },
      });
    sessionOf(a);

    expect((await disconnectApp({ clientId: CLIENT_ID })).ok).toBe(true);
    const audited = async () =>
      (
        await db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.capability, "disconnect_connected_app"))
          .orderBy(auditEvents.occurredAt)
      ).map((r) => r.entityId);
    // The row names the app that was found.
    expect(await audited()).toEqual([CLIENT_ID]);

    // The token already handed out stops at the per-call check.
    expect((await listTools(conn.a.accessToken)).status).toBe(401);
    // The refresh token is gone for good.
    expect((await refresh(h, conn.a.refreshToken)).status).toBe(400);
    expect(await listConnections(db, a.userId)).toEqual([]);

    // Another user's connection is untouched.
    expect((await listTools(conn.b.accessToken)).status).toBe(200);
    expect((await refresh(h, conn.b.refreshToken)).status).toBe(200);
    expect(await listConnections(db, b.userId)).toHaveLength(1);

    // Twice is fine, and the same app can connect again.
    expect((await disconnectApp({ clientId: CLIENT_ID })).ok).toBe(true);
    // Nothing was found, and typed text never stays.
    expect((await disconnectApp({ clientId: "free typed text" })).ok).toBe(
      true,
    );
    expect(await audited()).toEqual([CLIENT_ID, null, null]);
    const again = await connect(h, a);
    expect((await listTools(again.accessToken)).status).toBe(200);
    expect((await refresh(h, conn.a.refreshToken)).status).toBe(400);
  });

  it("takes the user from the session, not from the input", async () => {
    getSessionMock.mockResolvedValue({
      user: { id: member.userId },
      role: "owner",
      org: { id: ORG_ID },
    });
    await disconnectApp({ clientId: CLIENT_ID, userId: b.userId } as {
      clientId: string;
    });
    expect(await listConnections(db, b.userId)).toHaveLength(1);
  });

  it("keeps the host of an address whole and marks an id that is no address as not verified", async () => {
    const [row] = await db
      .select()
      .from(oauthConsent)
      .where(eq(oauthConsent.userId, b.userId));
    await db.insert(oauthClient).values({
      id: "oc-plain",
      clientId: "plain[x](https://y.test)",
      name: "Plain",
      redirectUris: [],
    });
    await db.insert(oauthConsent).values({
      ...row,
      id: "plain-consent",
      clientId: "plain[x](https://y.test)",
    });
    const apps = await listConnections(db, b.userId);
    const url = apps.find((a) => a.clientId === CLIENT_ID);
    const plain = apps.find((a) => a.clientId !== CLIENT_ID);
    expect(url).toMatchObject({
      host: "client.example.com",
      hostVerified: true,
    });
    expect(plain?.hostVerified).toBe(false);
    expect(plain?.host).not.toMatch(/[<>[\]]|https?:/);
    await db.delete(oauthConsent).where(eq(oauthConsent.id, "plain-consent"));
    await db.delete(oauthClient).where(eq(oauthClient.id, "oc-plain"));
  });

  it("lists an app once even when two consent rows exist", async () => {
    const [row] = await db
      .select()
      .from(oauthConsent)
      .where(eq(oauthConsent.userId, b.userId));
    await db.insert(oauthConsent).values({ ...row, id: "dup-consent" });
    expect(await listConnections(db, b.userId)).toHaveLength(1);
    await db.delete(oauthConsent).where(eq(oauthConsent.id, "dup-consent"));
  });

  it("refuses a missing session, bad input and the flag off", async () => {
    getSessionMock.mockResolvedValue(null);
    await expect(disconnectApp({ clientId: CLIENT_ID })).rejects.toThrow(
      "Unauthorized",
    );
    getSessionMock.mockResolvedValue({
      user: { id: b.userId },
      org: { id: ORG_ID },
      role: "accountant",
    });
    const bad = await disconnectApp({ clientId: 42 as unknown as string });
    expect(bad.ok === false && bad.error.code).toBe("invalid_input");
    vi.stubEnv("FEATURE_MCP", "");
    expect((await disconnectApp({ clientId: CLIENT_ID })).ok).toBe(false);
    vi.stubEnv("FEATURE_MCP", "on");
    expect(await listConnections(db, b.userId)).toHaveLength(1);
  });

  it("lets a user whose role changed since connecting still disconnect", async () => {
    const d = await signUp(h, "d@example.test", "admin");
    await connect(h, d);
    await db
      .update(orgMemberships)
      .set({ role: "member" })
      .where(eq(orgMemberships.userId, d.userId));
    getSessionMock.mockResolvedValue({
      user: { id: d.userId },
      org: { id: ORG_ID },
      role: "member",
    });
    expect(await listConnections(db, d.userId)).toHaveLength(1);
    expect((await disconnectApp({ clientId: CLIENT_ID })).ok).toBe(true);
    expect(await listConnections(db, d.userId)).toEqual([]);
  });

  it("rolls everything back when a step in the middle fails", async () => {
    const before = {
      consent: (await rows(oauthConsent)).length,
      refresh: (await rows(oauthRefreshToken)).length,
      access: (await db.select().from(oauthAccessToken)).length,
    };
    const failing = {
      transaction: (cb: (tx: unknown) => Promise<void>) =>
        db.transaction((tx) =>
          cb(
            new Proxy(tx, {
              get(target, prop, recv) {
                if (prop === "delete") {
                  return (table: unknown) => {
                    if (table === oauthConsent) throw new Error("boom");
                    return target.delete(table as never);
                  };
                }
                return Reflect.get(target, prop, recv);
              },
            }),
          ),
        ),
    } as unknown as Db;
    await expect(
      revokeConnection(failing, b.userId, CLIENT_ID),
    ).rejects.toThrow("boom");
    expect({
      consent: (await rows(oauthConsent)).length,
      refresh: (await rows(oauthRefreshToken)).length,
      access: (await db.select().from(oauthAccessToken)).length,
    }).toEqual(before);
    expect((await listTools(conn.b.accessToken)).status).toBe(200);
  });
});
