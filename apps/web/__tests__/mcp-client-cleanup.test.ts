import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { inArray } from "drizzle-orm";
import {
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
} from "@opentab/db/schema";
import {
  setupMcpAuth,
  signUp,
  pkce,
  authorizeUrl,
  call,
  type McpAuthHarness,
} from "./helpers/mcp-auth";

const DAY = 24 * 60 * 60 * 1000;
const IDLE = "https://idle.example.com/c.json";
const WITH_CONSENT = "https://consent.example.com/c.json";
const WITH_TOKEN = "https://token.example.com/c.json";
const FRESH = "https://fresh-row.example.com/c.json";
const ALL = [IDLE, WITH_CONSENT, WITH_TOKEN, FRESH];

describe("MCP OAuth server: clients nobody used are removed", () => {
  let h: McpAuthHarness;
  let userId: string;

  beforeAll(async () => {
    h = await setupMcpAuth();
    ({ userId } = await signUp(h, "owner@example.test"));
  }, 60_000);
  afterAll(() => h.teardown());

  function row(clientId: string, updatedAt: Date) {
    return {
      id: `id-${clientId}`,
      clientId,
      redirectUris: ["https://x.example.com/cb"],
      createdAt: updatedAt,
      updatedAt,
    };
  }

  it("on an authorize call, removes old clients with no consent and no token, and only those", async () => {
    const old = new Date(Date.now() - 3 * DAY);
    await h.db
      .insert(oauthClient)
      .values([
        row(IDLE, old),
        row(WITH_CONSENT, old),
        row(WITH_TOKEN, old),
        row(FRESH, new Date()),
      ]);
    await h.db.insert(oauthConsent).values({
      id: "consent-1",
      clientId: WITH_CONSENT,
      userId,
      scopes: ["mcp:read"],
      createdAt: old,
      updatedAt: old,
    });
    await h.db.insert(oauthRefreshToken).values({
      id: "rt-1",
      token: "hash",
      clientId: WITH_TOKEN,
      userId,
      scopes: ["mcp:read"],
      createdAt: old,
      expiresAt: new Date(Date.now() + DAY),
    });

    // A stranger with no session: the call that triggers the sweep.
    const { challenge } = pkce();
    await call(h, authorizeUrl(h, { challenge }));

    const left = await h.db
      .select({ clientId: oauthClient.clientId })
      .from(oauthClient)
      .where(inArray(oauthClient.clientId, ALL));
    expect(left.map((r) => r.clientId).sort()).toEqual(
      [WITH_CONSENT, WITH_TOKEN, FRESH].sort(),
    );
  });
});

describe("MCP OAuth server: the cleanup reads every page of rows in use", () => {
  let h: McpAuthHarness;
  let userId: string;

  beforeAll(async () => {
    h = await setupMcpAuth();
    ({ userId } = await signUp(h, "owner@example.test"));
  }, 60_000);
  afterAll(() => h.teardown());

  function row(clientId: string, updatedAt: Date) {
    return {
      id: `id-${clientId}`,
      clientId,
      redirectUris: ["https://x.example.com/cb"],
      createdAt: updatedAt,
      updatedAt,
    };
  }

  it("keeps every client in use when more than one page of rows exists", async () => {
    const old = new Date(Date.now() - 3 * DAY);
    const used = Array.from(
      { length: 150 },
      (_, i) => `https://used-${i}.example.com/c.json`,
    );
    await h.db.insert(oauthClient).values(used.map((id) => row(id, old)));
    await h.db.insert(oauthConsent).values(
      used.map((clientId, i) => ({
        id: `many-${i}`,
        clientId,
        userId,
        scopes: ["mcp:read"],
        createdAt: old,
        updatedAt: old,
      })),
    );
    const { challenge } = pkce();
    await call(h, authorizeUrl(h, { challenge }));
    const left = await h.db
      .select({ clientId: oauthClient.clientId })
      .from(oauthClient)
      .where(inArray(oauthClient.clientId, used));
    expect(left).toHaveLength(150);
  });
});
