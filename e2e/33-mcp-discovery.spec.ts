import { test, expect } from "@playwright/test";

// The MCP endpoint is on in the e2e server (FEATURE_MCP=on). A full
// sign-in and consent run needs a public https client document, so it is
// covered by the unit tests and the manual client run; this spec checks what
// an outside program sees before it has a token.

const RESOURCE_PATH = "/.well-known/oauth-protected-resource/api/mcp";

test.describe("MCP discovery", () => {
  test("names the resource and its authorization server", async ({
    request,
    baseURL,
  }) => {
    const res = await request.get(RESOURCE_PATH);
    expect(res.status()).toBe(200);
    const doc = await res.json();
    expect(doc.resource).toBe(`${baseURL}/api/mcp`);
    expect(doc.authorization_servers).toEqual([`${baseURL}/api/auth`]);
    expect(doc.scopes_supported).toEqual(["mcp:read"]);

    const server = await request.get(
      "/.well-known/oauth-authorization-server/api/auth",
    );
    expect(server.status()).toBe(200);
    const meta = await server.json();
    expect(meta.issuer).toBe(`${baseURL}/api/auth`);
    expect(meta.registration_endpoint).toBeUndefined();
    expect(meta.code_challenge_methods_supported).toEqual(["S256"]);
  });

  test("answers 401 with a challenge, not a redirect, without a token", async ({
    request,
  }) => {
    const res = await request.post("/api/mcp", {
      data: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      maxRedirects: 0,
    });
    expect(res.status()).toBe(401);
    expect(res.headers()["www-authenticate"]).toContain("resource_metadata");
  });

  test("refuses a foreign Origin and a foreign Host", async ({ request }) => {
    const origin = await request.post("/api/mcp", {
      data: {},
      headers: { origin: "https://evil.example.com" },
    });
    expect(origin.status()).toBe(403);
    const host = await request.post("/api/mcp", {
      data: {},
      headers: { host: "evil.example.com" },
    });
    expect(host.status()).toBe(403);
  });

  test("only answers POST", async ({ request }) => {
    expect((await request.get("/api/mcp")).status()).toBe(405);
  });

  test("a signed-out user is sent to sign in before the consent page", async ({
    page,
  }) => {
    await page.goto("/consent?client_id=x");
    await expect(page).toHaveURL(/\/login/);
  });
});
