import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  vi,
} from "vitest";
import { and, eq } from "drizzle-orm";
import { oauthConsent, oauthRefreshToken } from "@opentab/db/schema";
import {
  setupMcpAuth,
  signUp,
  pkce,
  authorizeUrl,
  call,
  CLIENT_ID,
  REDIRECT_URI,
  type McpAuthHarness,
} from "./helpers/mcp-auth";

describe("MCP OAuth server: removing a consent ends its tokens", () => {
  let h: McpAuthHarness;
  let cookie: string;
  let userId: string;

  beforeAll(async () => {
    h = await setupMcpAuth();
    ({ cookie, userId } = await signUp(h, "owner@example.test"));
  }, 60_000);
  afterAll(() => h.teardown());
  afterEach(() => vi.useRealTimers());

  async function token(body: Record<string, string>) {
    return call(h, `${h.config.origin}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: CLIENT_ID, ...body }),
    });
  }

  /** Full connect: authorize, accept consent, trade the code. */
  async function connect(): Promise<{ refresh: string }> {
    const { verifier, challenge } = pkce();
    const start = await call(h, authorizeUrl(h, { challenge }), { cookie });
    const location = new URL(start.headers.get("location")!, h.config.origin);
    let back = location;
    // With a consent already stored the library answers at once, with no page.
    if (location.pathname === "/consent") {
      const accept = await call(
        h,
        `${h.config.origin}/api/auth/oauth2/consent`,
        {
          method: "POST",
          cookie,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            accept: true,
            oauth_query: location.search.slice(1),
          }),
        },
      );
      back = new URL(((await accept.json()) as { url: string }).url);
    }
    const code = back.searchParams.get("code")!;
    const res = await token({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
      resource: h.config.resource,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { refresh_token: string };
    return { refresh: body.refresh_token };
  }

  const refresh = (refreshToken: string) =>
    token({ grant_type: "refresh_token", refresh_token: refreshToken });

  const consentRows = () =>
    h.db.select().from(oauthConsent).where(eq(oauthConsent.userId, userId));

  const refreshRows = () =>
    h.db
      .select()
      .from(oauthRefreshToken)
      .where(
        and(
          eq(oauthRefreshToken.userId, userId),
          eq(oauthRefreshToken.clientId, CLIENT_ID),
        ),
      );

  it("works before the consent is removed", async () => {
    const { refresh: r } = await connect();
    expect((await refresh(r)).status).toBe(200);
  });

  it("the library's delete-consent endpoint ends every token, also after a reconnect", async () => {
    const old = await connect();
    const [consent] = await consentRows();
    const del = await call(
      h,
      `${h.config.origin}/api/auth/oauth2/delete-consent`,
      {
        method: "POST",
        cookie,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: consent.id }),
      },
    );
    expect(del.status).toBe(200);
    expect(await refreshRows()).toHaveLength(0);
    expect((await refresh(old.refresh)).status).toBe(400);

    const fresh = await connect();
    const stale = await refresh(old.refresh);
    expect(stale.status).toBe(400);
    expect(((await stale.json()) as { error: string }).error).toBe(
      "invalid_grant",
    );
    expect((await refresh(fresh.refresh)).status).toBe(200);
  });

  it("a consent row deleted behind the library's back refuses the refresh grant", async () => {
    const old = await connect();
    await h.db.delete(oauthConsent).where(eq(oauthConsent.userId, userId));
    const res = await refresh(old.refresh);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe(
      "invalid_grant",
    );
    expect(await refreshRows()).toHaveLength(0);
  });

  it("checks the consent even when the request names no client (client assertion)", async () => {
    const old = await connect();
    await h.db.delete(oauthConsent).where(eq(oauthConsent.userId, userId));
    const res = await call(h, `${h.config.origin}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: old.refresh,
      }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe(
      "invalid_grant",
    );
    expect(await refreshRows()).toHaveLength(0);
  });

  it("a token from before a silent consent removal stays dead after a reconnect", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const old = await connect();
    await h.db.delete(oauthConsent).where(eq(oauthConsent.userId, userId));
    vi.setSystemTime(Date.now() + 5_000);
    const fresh = await connect();
    expect((await refresh(old.refresh)).status).toBe(400);
    expect((await refresh(fresh.refresh)).status).toBe(200);
  });
});
