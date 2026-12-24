import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { oauthConsent, users } from "@opentab/db/schema";
import {
  authorizeUrl,
  call,
  decodeClaims,
  pkce,
  REDIRECT_URI,
  CLIENT_ID,
  setupMcpAuth,
  signUp,
  type McpAuthHarness,
} from "./helpers/mcp-auth";

const ASKED = "mcp:read mcp:write offline_access";
const READ_ONLY = "mcp:read offline_access";

describe("consent to write, answered over HTTP", () => {
  let h: McpAuthHarness;
  let count = 0;
  type Person = { cookie: string; userId: string };

  beforeAll(async () => {
    h = await setupMcpAuth({}, ["mcp:read", "mcp:write", "offline_access"]);
  }, 60_000);
  afterAll(() => h.teardown());

  async function person(role: "owner" | "accountant" | "demo" = "owner") {
    const email = `${role}${++count}@example.test`;
    const p = await signUp(h, email, role === "demo" ? "owner" : role);
    if (role === "demo") {
      await h.db
        .update(users)
        .set({ isDemo: true })
        .where(eq(users.id, p.userId));
    }
    return p;
  }

  /** Opens consent for a request of `ASKED` and answers it with `body`. */
  async function answer(who: Person, body: Record<string, unknown>) {
    const { cookie } = who;
    const { verifier, challenge } = pkce();
    const start = await call(h, authorizeUrl(h, { challenge, scope: ASKED }), {
      cookie,
    });
    const loc = new URL(start.headers.get("location")!, h.config.origin);
    expect(loc.pathname).toBe("/consent");
    const res = await call(h, `${h.config.origin}/api/auth/oauth2/consent`, {
      method: "POST",
      cookie,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        accept: true,
        oauth_query: loc.search.slice(1),
        ...body,
      }),
    });
    return { res, verifier, userId: who.userId };
  }

  const stored = async (userId: string) =>
    (
      await h.db
        .select()
        .from(oauthConsent)
        .where(eq(oauthConsent.userId, userId))
    ).flatMap((r) => r.scopes);

  async function tokenScope(res: Response, verifier: string) {
    const { url } = (await res.json()) as { url: string };
    const token = await call(h, `${h.config.origin}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: new URL(url).searchParams.get("code")!,
        redirect_uri: REDIRECT_URI,
        client_id: CLIENT_ID,
        code_verifier: verifier,
        resource: h.config.resource,
      }),
    });
    const { access_token } = (await token.json()) as { access_token: string };
    return String(decodeClaims(access_token).scope).split(" ");
  }

  it("refuses an answer with no scope field, which the library reads as all", async () => {
    const { res, userId } = await answer(await person(), {});
    expect(res.status).toBe(400);
    expect(await stored(userId)).toEqual([]);
  });

  it("an unticked box (scope without write) stores and issues read only", async () => {
    const { res, verifier, userId } = await answer(await person(), {
      scope: READ_ONLY,
    });
    expect(res.status).toBe(200);
    expect(await stored(userId)).not.toContain("mcp:write");
    expect(await tokenScope(res, verifier)).not.toContain("mcp:write");
  });

  it("a ticked box stores write and the token names it", async () => {
    const { res, verifier, userId } = await answer(await person(), {
      scope: ASKED,
    });
    expect(res.status).toBe(200);
    expect(await stored(userId)).toContain("mcp:write");
    expect(await tokenScope(res, verifier)).toContain("mcp:write");
  });

  it("a second connection asking for write, box unticked, leaves read only", async () => {
    const who = await person();
    await answer(who, { scope: READ_ONLY });
    const { res, userId } = await answer(who, { scope: READ_ONLY });
    expect(res.status).toBe(200);
    expect(await stored(userId)).not.toContain("mcp:write");
  });

  it.each([
    ["an accountant", "accountant"],
    ["the demo account", "demo"],
  ] as const)("refuses write for %s and stores nothing", async (_n, role) => {
    const { res, userId } = await answer(await person(role), { scope: ASKED });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await stored(userId)).toEqual([]);
  });

  it("gives an accountant read only when the box is left out", async () => {
    const { res, userId } = await answer(await person("accountant"), {
      scope: READ_ONLY,
    });
    expect(res.status).toBe(200);
    expect(await stored(userId)).not.toContain("mcp:write");
  });

  it("refuses write without read", async () => {
    const { res } = await answer(await person(), { scope: "mcp:write" });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});
