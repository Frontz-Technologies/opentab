import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { handler, notFound } = vi.hoisted(() => ({
  handler: vi.fn(async () => new Response("served")),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("@/lib/auth-server", () => ({ auth: { handler } }));
vi.mock("next/navigation", () => ({
  notFound,
  redirect: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: {} }));

import { buildMcpAuthOptions, mcpAuthOptions } from "@/lib/mcp";
import { GET as protectedResource } from "@/app/.well-known/oauth-protected-resource/[[...path]]/route";
import { GET as serverMetadata } from "@/app/.well-known/oauth-authorization-server/api/auth/route";
import ConsentPage from "@/app/(auth)/consent/page";
import ConnectedAppsPage from "@/app/(app)/settings/integrations/connected-apps/page";
import * as mcpModule from "@/app/api/mcp/route";
import * as resourceModule from "@/app/.well-known/oauth-protected-resource/[[...path]]/route";
import * as serverModule from "@/app/.well-known/oauth-authorization-server/api/auth/route";

const mcpRoute = mcpModule.POST;

const WELL_KNOWN = "http://localhost:3000/.well-known/oauth-protected-resource";

describe("MCP with the flag off", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    handler.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("registers no plugin", () => {
    vi.stubEnv("FEATURE_MCP", "");
    expect(mcpAuthOptions()).toEqual({});
    vi.stubEnv("FEATURE_MCP", "off");
    expect(mcpAuthOptions()).toEqual({});
  });

  it("answers 404 on the metadata URLs without touching the auth handler", async () => {
    vi.stubEnv("FEATURE_MCP", "");
    expect((await protectedResource(new Request(WELL_KNOWN))).status).toBe(404);
    expect((await serverMetadata(new Request(WELL_KNOWN))).status).toBe(404);
    expect(handler).not.toHaveBeenCalled();
  });

  it("answers 404 on the consent page", async () => {
    vi.stubEnv("FEATURE_MCP", "");
    await expect(
      ConsentPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
  });

  it("answers 404 on the connected apps page", async () => {
    vi.stubEnv("FEATURE_MCP", "");
    notFound.mockClear();
    await expect(ConnectedAppsPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
  });

  it("answers 404 on /api/mcp, whatever the request carries", async () => {
    vi.stubEnv("FEATURE_MCP", "");
    const res = await mcpRoute(
      new Request("http://localhost:3000/api/mcp", {
        method: "POST",
        headers: { authorization: "Bearer anything" },
        body: "{}",
      }),
    );
    expect(res.status).toBe(404);
    expect(handler).not.toHaveBeenCalled();
  });

  const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

  it.each([
    ["/api/mcp", () => mcpModule],
    ["the protected resource metadata", () => resourceModule],
    ["the authorization server metadata", () => serverModule],
  ])("answers 404 to every method on %s, never 405", async (_n, mod) => {
    vi.stubEnv("FEATURE_MCP", "");
    const handlers = mod() as Record<string, (r: Request) => Promise<Response>>;
    for (const method of METHODS) {
      expect(handlers[method], method).toBeTypeOf("function");
      const res = await handlers[method](
        new Request("http://localhost:3000/x", { method }),
      );
      expect(res.status, method).toBe(404);
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it("answers 405 to the methods that are not served when the flag is on", async () => {
    vi.stubEnv("FEATURE_MCP", "on");
    expect((await mcpModule.GET()).status).toBe(405);
    expect((await mcpModule.DELETE()).status).toBe(405);
    expect((await resourceModule.POST()).status).toBe(405);
    expect((await serverModule.POST()).status).toBe(405);
    expect(handler).not.toHaveBeenCalled();
  });

  it("serves the metadata when the flag is on", async () => {
    vi.stubEnv("FEATURE_MCP", "on");
    const res = await protectedResource(new Request(WELL_KNOWN));
    expect(await res.text()).toBe("served");
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("MCP with the flag on", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("registers jwt, the OAuth server and client documents", () => {
    vi.stubEnv("FEATURE_MCP", "on");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    const options = mcpAuthOptions() as ReturnType<typeof buildMcpAuthOptions>;
    const ids = options.plugins.map((p) => p.id);
    expect(ids).toEqual(["jwt", "oauth-provider", "cimd"]);
  });

  it.each([
    ["no public address", undefined],
    ["a plain http public address", "http://app.example.com"],
    ["an address with a path", "https://app.example.com/opentab"],
  ])("registers nothing, and does not throw, with %s", async (_n, url) => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("FEATURE_MCP", "on");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", url ?? "");
    expect(mcpAuthOptions()).toEqual({});
    expect((await protectedResource(new Request(WELL_KNOWN))).status).toBe(404);
    spy.mockRestore();
  });
});
