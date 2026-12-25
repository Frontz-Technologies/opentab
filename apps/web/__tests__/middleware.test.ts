import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";

function makeRequest(pathname: string, withSession = false): NextRequest {
  const url = new URL(`https://opentab.test${pathname}`);
  const headers = new Headers();
  if (withSession) {
    headers.set("cookie", "better-auth.session_token=fake");
  }
  return new NextRequest(url, { headers });
}

describe("middleware publicPaths", () => {
  it("passes /api/healthz through without redirect when unauthenticated", () => {
    const res = middleware(makeRequest("/api/healthz"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it("passes /legal through without redirect when unauthenticated", () => {
    const res = middleware(makeRequest("/legal"));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it("still redirects unauthenticated app routes to /login", () => {
    const res = middleware(makeRequest("/dashboard"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
  });

  it("lets authenticated app routes through", () => {
    const res = middleware(makeRequest("/dashboard", true));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it.each([
    "/api/mcp",
    "/.well-known/oauth-protected-resource/api/mcp",
    "/.well-known/oauth-authorization-server/api/auth",
  ])(
    "passes %s through without a session (the route checks the token)",
    (path) => {
      const res = middleware(makeRequest(path));
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
    },
  );

  it.each(["/api/mcpx", "/legalese", "/login-evil", "/api/healthzz"])(
    "does not treat %s as public just because it starts like a public path",
    (path) => {
      const res = middleware(makeRequest(path));
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/login");
    },
  );

  it("still passes paths below a public path", () => {
    expect(middleware(makeRequest("/api/auth/get-session")).status).toBe(200);
    expect(middleware(makeRequest("/legal/terms")).status).toBe(200);
  });

  it("forbids framing of the consent page and of nothing else", () => {
    const consent = middleware(makeRequest("/consent?client_id=x", true));
    expect(consent.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'none'",
    );
    expect(consent.headers.get("x-frame-options")).toBe("DENY");
    const other = middleware(makeRequest("/dashboard", true));
    expect(other.headers.get("content-security-policy")).toBeNull();
  });

  it("forbids framing of the approvals page, also with an id", () => {
    vi.stubEnv("FEATURE_MCP", "on");
    const id = "11111111-1111-4111-8111-111111111111";
    for (const path of ["/approvals", `/approvals?id=${id}`]) {
      const page = middleware(makeRequest(path, true));
      expect(page.headers.get("content-security-policy")).toBe(
        "frame-ancestors 'none'",
      );
      expect(page.headers.get("x-frame-options")).toBe("DENY");
    }
    vi.unstubAllEnvs();
  });

  it("answers a real 404 on approvals when the flag is off", () => {
    vi.stubEnv("FEATURE_MCP", "");
    expect(middleware(makeRequest("/approvals", true)).status).toBe(404);
    expect(middleware(makeRequest("/approvals/", true)).status).toBe(404);
    expect(middleware(makeRequest("/approvalsx", true)).status).toBe(200);
    vi.unstubAllEnvs();
  });

  it("answers a real 404 on connected apps when the flag is off, and serves it when on", () => {
    const path = "/settings/integrations/connected-apps";
    vi.stubEnv("FEATURE_MCP", "");
    expect(middleware(makeRequest(path, true)).status).toBe(404);
    expect(middleware(makeRequest(`${path}/`, true)).status).toBe(404);
    expect(middleware(makeRequest("/settings", true)).status).toBe(200);
    vi.stubEnv("FEATURE_MCP", "on");
    expect(middleware(makeRequest(path, true)).status).toBe(200);
    vi.unstubAllEnvs();
  });

  it("keeps /consent behind sign-in", () => {
    const res = middleware(makeRequest("/consent?client_id=x"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
  });
});

const TOKEN = "A".repeat(43);

describe("middleware accountant share paths", () => {
  it.each([
    `/share/package/${TOKEN}`,
    `/share/package/${TOKEN}/unlock`,
    `/share/package/${TOKEN}/download`,
    `/share/package/${"a-_Z9".repeat(8)}abc`,
  ])("lets %s through without a session, with the share headers", (path) => {
    const res = middleware(makeRequest(path));
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe(
      "noindex, nofollow, noarchive",
    );
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain(
      "script-src 'none'",
    );
  });

  it.each([
    "/share",
    "/share/",
    "/share/package",
    "/share/package/",
    "/share/packages",
    `/share/packages/${TOKEN}`,
    `/share/package/${TOKEN}/`,
    `/share/package/${TOKEN}/other`,
    `/share/package/${TOKEN}/unlock/extra`,
    `/share/package/${TOKEN}x`,
    `/share/package/${TOKEN.slice(1)}`,
    `/share/package/${TOKEN}%2f..`,
    `/share/package/${"é".repeat(43)}`,
    `/share/package/${TOKEN}/Unlock`,
    `/api/share/package/${TOKEN}`,
    "/api/share",
    "/api/sharefoo",
    "/accountant",
  ])("redirects %s to /login without a session", (path) => {
    const res = middleware(makeRequest(path));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
    expect(res.headers.get("content-security-policy")).toBeNull();
  });
});
