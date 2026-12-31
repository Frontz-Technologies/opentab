import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { oauthConsent, orgMemberships } from "@opentab/db/schema";
import {
  setupMcpAuth,
  signUp,
  pkce,
  decodeClaims,
  authorizeUrl,
  call,
  clientDocuments,
  validClientDocument,
  CLIENT_ID,
  REDIRECT_URI,
  type McpAuthHarness,
} from "./helpers/mcp-auth";

describe("MCP OAuth server (plugins on)", () => {
  let h: McpAuthHarness;
  let cookie: string;
  let userId: string;

  beforeAll(async () => {
    h = await setupMcpAuth();
    ({ cookie, userId } = await signUp(h, "owner@example.test"));
  }, 60_000);
  afterAll(() => h.teardown());

  async function startConsent(scope?: string) {
    const { verifier, challenge } = pkce();
    const res = await call(h, authorizeUrl(h, { challenge, scope }), {
      cookie,
    });
    return { res, verifier };
  }

  it("sends a signed-out user to the login page with the signed request", async () => {
    const { challenge } = pkce();
    const res = await call(h, authorizeUrl(h, { challenge }));
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location")!, h.config.origin);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("sig")).toBeTruthy();
    expect(loc.searchParams.get("client_id")).toBe(CLIENT_ID);
  });

  it("accepts mcp:read + offline_access and sends a signed-in user to consent", async () => {
    const { res } = await startConsent();
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location")!, h.config.origin);
    expect(loc.pathname).toBe("/consent");
    expect(loc.searchParams.get("scope")).toBe("mcp:read offline_access");
  });

  it.each([["openid"], ["mcp:write"], ["mcp:read profile"], ["email"]])(
    "refuses scope %s",
    async (scope) => {
      const { res } = await startConsent(scope);
      expect(res.status).toBe(302);
      const loc = new URL(res.headers.get("location")!, h.config.origin);
      const errored = loc.searchParams.get("error");
      expect(errored).toBe("invalid_scope");
      expect(loc.pathname).not.toBe("/consent");
    },
  );

  it("deny returns the user to the client with an error and stores nothing", async () => {
    const { res } = await startConsent();
    const consentLoc = new URL(res.headers.get("location")!, h.config.origin);
    const oauthQuery = consentLoc.search.slice(1);
    const deny = await call(h, `${h.config.origin}/api/auth/oauth2/consent`, {
      method: "POST",
      cookie,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accept: false, oauth_query: oauthQuery }),
    });
    const body = (await deny.json()) as { url: string };
    const back = new URL(body.url);
    expect(back.origin + back.pathname).toBe(REDIRECT_URI);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe("state-1");
    const rows = await h.db
      .select()
      .from(oauthConsent)
      .where(eq(oauthConsent.userId, userId));
    expect(rows).toHaveLength(0);
  });

  it("accept stores the consent and issues a token bound to the MCP resource", async () => {
    const { res, verifier } = await startConsent();
    const consentLoc = new URL(res.headers.get("location")!, h.config.origin);
    const accept = await call(h, `${h.config.origin}/api/auth/oauth2/consent`, {
      method: "POST",
      cookie,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        accept: true,
        oauth_query: consentLoc.search.slice(1),
      }),
    });
    const { url } = (await accept.json()) as { url: string };
    const code = new URL(url).searchParams.get("code");
    expect(code).toBeTruthy();

    const token = await call(h, `${h.config.origin}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code!,
        redirect_uri: REDIRECT_URI,
        client_id: CLIENT_ID,
        code_verifier: verifier,
        resource: h.config.resource,
      }),
    });
    expect(token.status).toBe(200);
    const tokens = (await token.json()) as {
      access_token: string;
      refresh_token?: string;
      id_token?: string;
      expires_in: number;
    };
    const claims = decodeClaims(tokens.access_token);
    expect(claims.aud).toBe(h.config.resource);
    expect(claims.sub).toBe(userId);
    expect(claims.azp).toBe(CLIENT_ID);
    expect(claims.iss).toBe(`${h.config.origin}/api/auth`);
    expect(String(claims.scope).split(" ")).toContain("mcp:read");
    expect(tokens.expires_in).toBe(600);
    expect(tokens.refresh_token).toBeTruthy();
    expect(tokens.id_token).toBeUndefined();
    const rows = await h.db
      .select()
      .from(oauthConsent)
      .where(eq(oauthConsent.userId, userId));
    expect(rows).toHaveLength(1);
    expect(rows[0].scopes).toContain("mcp:read");
  });

  it("has no registration endpoint", async () => {
    const res = await call(h, `${h.config.origin}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "x",
        redirect_uris: ["https://evil.example.com/cb"],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(res.status).not.toBe(201);
    expect(res.status).toBeGreaterThanOrEqual(400);
    const meta = await call(
      h,
      `${h.config.origin}/.well-known/oauth-authorization-server/api/auth`,
    );
    const doc = (await meta.json()) as Record<string, unknown>;
    expect(doc.registration_endpoint).toBeUndefined();
    expect(doc.client_id_metadata_document_supported).toBe(true);
    expect(doc.code_challenge_methods_supported).toEqual(["S256"]);
    expect(doc.issuer).toBe(`${h.config.origin}/api/auth`);
  });

  it("publishes the resource and its authorization server", async () => {
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/api/mcp",
    ]) {
      const res = await call(h, `${h.config.origin}${path}`);
      expect(res.status).toBe(200);
      const doc = (await res.json()) as Record<string, unknown>;
      expect(doc.resource).toBe(h.config.resource);
      expect(doc.authorization_servers).toEqual([
        `${h.config.origin}/api/auth`,
      ]);
      expect(doc.scopes_supported).toEqual(["mcp:read"]);
    }
  });

  it.each(["update-consent", "delete-consent"])(
    "closes the library's %s endpoint, so consent changes only on the consent screen",
    async (name) => {
      // The consent stored by the accept test above.
      const [consent] = await h.db
        .select()
        .from(oauthConsent)
        .where(eq(oauthConsent.userId, userId));
      expect(consent).toBeTruthy();
      const res = await call(h, `${h.config.origin}/api/auth/oauth2/${name}`, {
        method: "POST",
        cookie,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: consent.id,
          update: { scopes: ["mcp:write"] },
        }),
      });
      expect(res.status).toBe(404);
      const [after] = await h.db
        .select()
        .from(oauthConsent)
        .where(eq(oauthConsent.id, consent.id));
      expect(after.scopes).toEqual(consent.scopes);
    },
  );

  it("does not hand out session JWTs from /token", async () => {
    const res = await call(h, `${h.config.origin}/api/auth/token`, { cookie });
    expect(res.status).toBe(404);
  });

  it("refuses a signed-in user creating a client or a resource by hand", async () => {
    const create = await call(
      h,
      `${h.config.origin}/api/auth/oauth2/create-client`,
      {
        method: "POST",
        cookie,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "mine",
          redirect_uris: ["https://evil.example.com/cb"],
          token_endpoint_auth_method: "none",
        }),
      },
    );
    expect(create.status).toBe(401);
    const resource = await call(
      h,
      `${h.config.origin}/api/auth/admin/oauth2/resources`,
      {
        method: "POST",
        cookie,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          identifier: "https://evil.example.com/x",
          name: "x",
        }),
      },
    );
    expect(resource.status).toBeGreaterThanOrEqual(400);
  });

  describe("client documents", () => {
    it("refuses a document that names a different client_id", async () => {
      clientDocuments.set(CLIENT_ID, () =>
        validClientDocument({ client_id: "https://other.example.com/c.json" }),
      );
      const { res } = await startConsent();
      const loc = new URL(res.headers.get("location")!, h.config.origin);
      expect(loc.pathname).not.toBe("/consent");
    });

    it("refuses a document without a client name", async () => {
      clientDocuments.set(CLIENT_ID, () =>
        validClientDocument({ client_name: undefined }),
      );
      const { res } = await startConsent();
      const loc = new URL(res.headers.get("location")!, h.config.origin);
      expect(loc.pathname).not.toBe("/consent");
    });

    it("shows a plain error, with no redirect to an unverified address, when a new client's document cannot be fetched", async () => {
      const fresh = "https://fresh.example.com/c.json";
      const { challenge } = pkce();
      const q = new URLSearchParams({
        response_type: "code",
        client_id: fresh,
        redirect_uri: "https://fresh.example.com/cb",
        scope: "mcp:read",
        state: "s",
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource: h.config.resource,
      });
      const res = await call(
        h,
        `${h.config.origin}/api/auth/oauth2/authorize?${q}`,
        { cookie },
      );
      const loc = new URL(res.headers.get("location") ?? "/", h.config.origin);
      expect(loc.host).not.toBe("fresh.example.com");
      expect(loc.pathname).not.toBe("/consent");
    });

    it.each([
      ["http scheme", "http://client.example.com/c.json"],
      ["IP address", "https://203.0.113.9/c.json"],
      ["other port", "https://client.example.com:8443/c.json"],
      ["single-label host", "https://intranet/c.json"],
    ])("never fetches a client id with a %s", async (_n, clientId) => {
      let fetched = false;
      clientDocuments.set(clientId, () => {
        fetched = true;
        return validClientDocument({ client_id: clientId });
      });
      const { challenge } = pkce();
      const q = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: REDIRECT_URI,
        scope: "mcp:read",
        state: "s",
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource: h.config.resource,
      });
      const res = await call(
        h,
        `${h.config.origin}/api/auth/oauth2/authorize?${q}`,
        { cookie },
      );
      const loc = new URL(res.headers.get("location") ?? "/", h.config.origin);
      expect(fetched).toBe(false);
      expect(loc.pathname).not.toBe("/consent");
    });
  });

  describe("roles are checked on the server", () => {
    it("refuses a member at authorize and at consent, with no code and no stored consent", async () => {
      const member = await signUp(h, "member@example.test", "member");
      // A signed request from the owner's session is valid for any session,
      // so a member who posts it directly is the case to refuse.
      const { res } = await startConsent();
      const oauthQuery = new URL(
        res.headers.get("location")!,
        h.config.origin,
      ).search.slice(1);

      const { challenge } = pkce();
      const authorize = await call(h, authorizeUrl(h, { challenge }), {
        cookie: member.cookie,
      });
      expect(authorize.status).toBe(403);

      const consent = await call(
        h,
        `${h.config.origin}/api/auth/oauth2/consent`,
        {
          method: "POST",
          cookie: member.cookie,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ accept: true, oauth_query: oauthQuery }),
        },
      );
      expect(consent.status).toBe(403);
      expect(await consent.text()).not.toContain("code=");
      const rows = await h.db
        .select()
        .from(oauthConsent)
        .where(eq(oauthConsent.userId, member.userId));
      expect(rows).toHaveLength(0);
    });

    it("refuses a user whose role was taken away after sign-in", async () => {
      const user = await signUp(h, "demoted@example.test", "admin");
      const { challenge } = pkce();
      const before = await call(h, authorizeUrl(h, { challenge }), {
        cookie: user.cookie,
      });
      expect(before.status).toBe(302);
      await h.db
        .update(orgMemberships)
        .set({ role: "member" })
        .where(eq(orgMemberships.userId, user.userId));
      const after = await call(h, authorizeUrl(h, { challenge }), {
        cookie: user.cookie,
      });
      expect(after.status).toBe(403);
    });

    it("refuses a user with no organisation", async () => {
      const res = await h.auth.api.signUpEmail({
        body: {
          email: "noorg@example.test",
          password: "correct-horse-battery",
          name: "No Org",
          country: "GR",
          currency: "EUR",
        },
        asResponse: true,
      });
      const cookie = res.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
      const { challenge } = pkce();
      const authorize = await call(h, authorizeUrl(h, { challenge }), {
        cookie,
      });
      expect(authorize.status).toBe(403);
    });
  });
});
