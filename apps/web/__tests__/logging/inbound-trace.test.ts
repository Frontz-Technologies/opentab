// A real HTTP server with Sentry (default integrations) and OpenTelemetry set
// up like instrumentation.ts. The client's trace headers must not become the
// request's trace, each request keeps its own Sentry scope, and nothing
// trace-related goes out on outbound requests.
import * as Sentry from "@sentry/nextjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sentryTraceOptions } from "@/lib/sentry/trace-options";
import { stripInboundTraceHeaders } from "@/lib/logging/inbound-trace";
import {
  CLIENT_HEADERS,
  CLIENT_TRACE_ID,
  get,
  startServers,
  type TestServers,
} from "./inbound-server";

let servers: TestServers;

beforeAll(async () => {
  stripInboundTraceHeaders();
  // Tracing on: this is when Sentry would add trace headers to outbound calls.
  servers = await startServers({ ...sentryTraceOptions, tracesSampleRate: 1 });
  await get(servers.app, CLIENT_HEADERS);
  await get(servers.app, CLIENT_HEADERS);
  // `beforeSend` runs async: wait for it, so every event is recorded.
  expect(await Sentry.flush(2000)).toBe(true);
});
afterAll(() => servers.close());

describe("inbound trace headers", () => {
  it("never reach the handler, and set no active trace", () => {
    expect(servers.seen).toHaveLength(2);
    for (const s of servers.seen) {
      expect(s.activeTraceId).toBeUndefined();
      for (const name of Object.keys(CLIENT_HEADERS)) {
        expect(s.headers[name]).toBeUndefined();
      }
    }
  });

  it("keep one Sentry isolation scope per request", () => {
    const [a, b] = servers.seen;
    expect(a.isolationScope).not.toBe(b.isolationScope);
  });

  it("are not added to outbound requests", () => {
    expect(servers.upstreamHeaders).toHaveLength(2);
    for (const headers of servers.upstreamHeaders) {
      for (const name of ["sentry-trace", "baggage", "traceparent"]) {
        expect(headers[name]).toBeUndefined();
      }
    }
  });

  it("tag a captured error with the request's trace id", () => {
    expect(servers.events).toHaveLength(2);
    const ids = servers.events.map((e) => e.tags?.trace_id);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids).not.toContain(CLIENT_TRACE_ID);
  });

  it("leave only scheme and host in outbound breadcrumbs", () => {
    const http = servers.breadcrumbs.filter((b) => b.category === "http");
    expect(http.length).toBeGreaterThan(0);
    for (const b of http) {
      expect(b.data?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    }
    const dump = JSON.stringify(http);
    expect(dump).not.toContain("private");
    expect(dump).not.toContain("token");
  });
});
