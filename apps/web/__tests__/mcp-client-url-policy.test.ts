import { describe, it, expect } from "vitest";
import { isClientDocumentUrlAllowed } from "@/lib/mcp/client-url-policy";

describe("isClientDocumentUrlAllowed", () => {
  it.each([
    ["plain http", "http://client.example.com/m.json"],
    ["user-info", "https://u:p@client.example.com/m.json"],
    ["other port", "https://client.example.com:8443/m.json"],
    ["IPv4 literal", "https://192.168.1.1/c.json"],
    ["IPv6 literal", "https://[2606:2800:220:1::1]/c.json"],
    ["single-label host", "https://intranet/c.json"],
    ["trailing dot", "https://client.example.com./c.json"],
    ["garbage", "not a url"],
  ])("refuses %s", (_n, url) => {
    expect(isClientDocumentUrlAllowed(url)).toBe(false);
  });

  it("refuses a host outside the allow list", () => {
    expect(
      isClientDocumentUrlAllowed("https://other.example.com/c.json", [
        "claude.example.com",
      ]),
    ).toBe(false);
  });

  it.each([
    ["https://client.example.com/oauth/client.json", []],
    ["https://client.example.com:443/c.json", []],
    ["https://CLIENT.example.com/c.json", ["client.example.com"]],
  ])("accepts %s", (url, list) => {
    expect(isClientDocumentUrlAllowed(url, list)).toBe(true);
  });
});
