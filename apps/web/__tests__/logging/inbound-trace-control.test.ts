// Control for inbound-trace.test.ts: without the strip, the client's trace id
// becomes the active trace; with tracing on and no `tracePropagationTargets`,
// outbound requests carry trace headers, and a default breadcrumb keeps the
// path and query. If either ever fails, the matching
// test in inbound-trace.test.ts proves nothing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CLIENT_HEADERS,
  CLIENT_TRACE_ID,
  get,
  startServers,
  type TestServers,
} from "./inbound-server";

let servers: TestServers;

beforeAll(async () => {
  servers = await startServers({
    enableOpenTelemetrySetup: false,
    tracesSampleRate: 1,
  });
  await get(servers.app, CLIENT_HEADERS);
});
afterAll(() => servers.close());

describe("without the strip and the propagation targets", () => {
  it("the client's trace id becomes the active trace", () => {
    expect(servers.seen[0].activeTraceId).toBe(CLIENT_TRACE_ID);
  });

  it("outbound requests carry trace headers", () => {
    const h = servers.upstreamHeaders[0];
    expect(h["sentry-trace"] ?? h.traceparent).toBeDefined();
  });

  it("a default outbound breadcrumb keeps the path and query", () => {
    const http = servers.breadcrumbs.filter((b) => b.category === "http");
    expect(JSON.stringify(http)).toContain("private/path");
  });
});
