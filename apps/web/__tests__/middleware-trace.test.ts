import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";

const TRACE = /^[0-9a-f]{32}$/;

function makeRequest(
  pathname: string,
  withSession = false,
  extra: Record<string, string> = {},
): NextRequest {
  const headers = new Headers(extra);
  if (withSession) headers.set("cookie", "better-auth.session_token=fake");
  return new NextRequest(new URL(`https://opentab.test${pathname}`), {
    headers,
  });
}

describe("middleware trace headers", () => {
  it.each([
    ["a public path", "/api/healthz", false],
    ["a static path", "/_next/static/x.js", false],
    ["a redirect to login", "/dashboard", false],
    ["an authenticated page", "/dashboard", true],
    ["a share path", "/share/abc", false],
  ])("echoes x-trace-id on %s", (_name, path, session) => {
    const res = middleware(makeRequest(path, session));
    expect(res.headers.get("x-trace-id")).toMatch(TRACE);
  });

  it("echoes x-trace-id on the 404 for the hidden connected-apps page", () => {
    const res = middleware(
      makeRequest("/settings/integrations/connected-apps", true),
    );
    expect(res.status).toBe(404);
    expect(res.headers.get("x-trace-id")).toMatch(TRACE);
  });

  it("never reuses a trace id sent by the client", () => {
    const res = middleware(
      makeRequest("/dashboard", true, {
        "x-trace-id": "f".repeat(32),
        traceparent: `00-${"e".repeat(32)}-${"d".repeat(16)}-01`,
      }),
    );
    const id = res.headers.get("x-trace-id");
    expect(id).toMatch(TRACE);
    expect(id).not.toBe("f".repeat(32));
    expect(id).not.toBe("e".repeat(32));
  });

  it("forwards its own traceparent and drops the client's tracestate", () => {
    const res = middleware(
      makeRequest("/dashboard", true, {
        tracestate: "vendor=x",
        traceparent: `00-${"e".repeat(32)}-${"d".repeat(16)}-01`,
      }),
    );
    const id = res.headers.get("x-trace-id");
    expect(res.headers.get("x-middleware-override-headers")).toContain(
      "traceparent",
    );
    expect(res.headers.get("x-middleware-override-headers")).not.toContain(
      "tracestate",
    );
    expect(res.headers.get("x-middleware-request-traceparent")).toMatch(
      new RegExp(`^00-${id}-[0-9a-f]{16}-01$`),
    );
    expect(res.headers.get("x-middleware-request-tracestate")).toBeNull();
  });
});
