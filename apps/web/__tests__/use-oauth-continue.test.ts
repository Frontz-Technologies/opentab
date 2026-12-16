// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import { useOAuthContinue } from "@/hooks/use-oauth-continue";

function nextUrl(data: unknown) {
  const { result } = renderHook(() => useOAuthContinue());
  return result.current.nextUrl(data);
}

describe("useOAuthContinue.nextUrl", () => {
  it("resolves the path the server answers with on this origin", () => {
    expect(nextUrl({ redirect: true, url: "/consent?sig=1" })).toBe(
      `${window.location.origin}/consent?sig=1`,
    );
  });

  it("keeps a full address", () => {
    expect(
      nextUrl({ redirect: true, url: "https://client.example.com/cb?code=1" }),
    ).toBe("https://client.example.com/cb?code=1");
  });

  it.each([
    [{ redirect: false, url: "/consent" }],
    [{ redirect: true, url: "javascript:alert(1)" }],
    [{ redirect: true }],
    [null],
  ])("gives null for %j", (data) => {
    expect(nextUrl(data)).toBeNull();
  });
});
