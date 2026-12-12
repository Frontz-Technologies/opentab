// LM-1 spike: one trace id spans a server action, enqueue() and the log
// lines they write, with the Sentry DSN unset. The same scenario with the
// DSN set lives in trace-context-sentry.test.ts (global OpenTelemetry state
// is per process, so each setup needs its own test file).
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { context, propagation, trace } from "@opentelemetry/api";
import { registerOTel } from "@vercel/otel";
import { createLogger } from "@/lib/logging";
import { captureLogs, runActionScenario } from "./trace-scenario";

let capture: ReturnType<typeof captureLogs>;

describe("trace context, Sentry DSN unset", () => {
  beforeAll(() => {
    registerOTel({ serviceName: "opentab-test", spanProcessors: [] });
  });
  afterEach(() => capture?.restore());

  it("carries one trace id through await, enqueue and log lines", async () => {
    capture = captureLogs();
    const result = await runActionScenario();

    expect(result.rootTraceId).toMatch(/^[0-9a-f]{32}$/);
    expect(capture.lines).toHaveLength(3);
    for (const line of capture.lines) {
      expect(line.traceId).toBe(result.rootTraceId);
    }
    // What enqueue() will copy into the job data names the same trace.
    expect(result.traceparent).toMatch(
      new RegExp(`^00-${result.rootTraceId}-[0-9a-f]{16}-0[01]$`),
    );
  });

  it("gives two parallel requests two different ids", async () => {
    capture = captureLogs();
    const [a, b] = await Promise.all([
      runActionScenario(),
      runActionScenario(),
    ]);
    expect(a.rootTraceId).not.toBe(b.rootTraceId);
    expect(capture.lines).toHaveLength(6);
    for (const id of [a.rootTraceId, b.rootTraceId]) {
      expect(capture.lines.filter((l) => l.traceId === id)).toHaveLength(3);
    }
  });

  it("adopts the traceparent that middleware forwards", async () => {
    capture = captureLogs();
    const forwarded = "0af7651916cd43dd8448eb211c80319c";
    const parent = propagation.extract(context.active(), {
      traceparent: `00-${forwarded}-b7ad6b7169203331-01`,
    });
    await context.with(parent, () =>
      trace.getTracer("test").startActiveSpan("GET /x", async (span) => {
        createLogger("t").info("inside");
        span.end();
      }),
    );
    expect(capture.lines[0].traceId).toBe(forwarded);
  });

  it("logs no traceId outside any span", () => {
    capture = captureLogs();
    createLogger("t").info("no span");
    expect(capture.lines[0].traceId).toBeUndefined();
  });
});
