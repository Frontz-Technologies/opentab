import { describe, it, expect, vi } from "vitest";
import {
  isMcpEnabled,
  parseAllowedClientHosts,
  getMcpConfig,
} from "@/lib/mcp/config";

describe("isMcpEnabled", () => {
  it("is on only for exactly 'on'", () => {
    const url = { NEXT_PUBLIC_APP_URL: "https://app.example.com" };
    expect(isMcpEnabled({ FEATURE_MCP: "on", ...url })).toBe(true);
    expect(isMcpEnabled({ ...url })).toBe(false);
    expect(isMcpEnabled({ FEATURE_MCP: "off", ...url })).toBe(false);
    expect(isMcpEnabled({ FEATURE_MCP: "true", ...url })).toBe(false);
    expect(isMcpEnabled({ FEATURE_MCP: "ON", ...url })).toBe(false);
  });

  it.each([
    ["no public address", undefined],
    ["a plain http public address", "http://app.example.com"],
    ["an address with a path", "https://app.example.com/opentab"],
  ])("is off, with one log line and no throw, for %s", (_n, url) => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const env = { FEATURE_MCP: "on", NEXT_PUBLIC_APP_URL: url };
    expect(isMcpEnabled(env)).toBe(false);
    expect(isMcpEnabled(env)).toBe(false);
    const lines = spy.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l.includes("MCP is switched off"))).toHaveLength(
      1,
    );
    spy.mockRestore();
  });

  it("logs once even when the module is loaded twice (one bundle per route)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const env = { FEATURE_MCP: "on", NEXT_PUBLIC_APP_URL: "ftp://dup.example" };
    expect(isMcpEnabled(env)).toBe(false);
    vi.resetModules();
    const second = await import("@/lib/mcp/config");
    expect(second.isMcpEnabled(env)).toBe(false);
    const lines = spy.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l.includes("MCP is switched off"))).toHaveLength(
      1,
    );
    spy.mockRestore();
  });
});

describe("parseAllowedClientHosts", () => {
  it("trims, lower-cases and drops empties", () => {
    expect(parseAllowedClientHosts(" Foo.com , BAR ,")).toEqual([
      "foo.com",
      "bar",
    ]);
    expect(parseAllowedClientHosts(undefined)).toEqual([]);
    expect(parseAllowedClientHosts("")).toEqual([]);
  });
});

describe("getMcpConfig", () => {
  it("builds the resource from an https origin", () => {
    const cfg = getMcpConfig({
      NEXT_PUBLIC_APP_URL: "https://app.example.com",
      MCP_ALLOWED_CLIENT_HOSTS: "Client.Example.com",
    });
    expect(cfg.origin).toBe("https://app.example.com");
    expect(cfg.resource).toBe("https://app.example.com/api/mcp");
    expect(cfg.host).toBe("app.example.com");
    expect(cfg.allowedClientHosts).toEqual(["client.example.com"]);
  });

  it.each([
    ["http://localhost:3000", "localhost:3000"],
    ["http://127.0.0.1:3000", "127.0.0.1:3000"],
  ])("accepts loopback http %s", (url, host) => {
    expect(getMcpConfig({ NEXT_PUBLIC_APP_URL: url }).host).toBe(host);
  });

  it.each([
    ["missing", undefined],
    ["http on a public host", "http://example.com"],
    ["a path", "https://example.com/app"],
    ["a query", "https://example.com?x=1"],
    ["credentials", "https://user:pass@example.com"],
    ["garbage", "not a url"],
  ])("throws for %s", (_name, url) => {
    expect(() => getMcpConfig({ NEXT_PUBLIC_APP_URL: url })).toThrow();
  });
});
