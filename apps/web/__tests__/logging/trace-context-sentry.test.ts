// Sentry DSN set: same scenario as trace-context.test.ts, with
// Sentry initialised after registerOTel the way instrumentation.ts does it.
// `enableOpenTelemetrySetup: false` keeps Sentry from installing a second
// tracer provider and propagator over ours.
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { sentryTraceOptions } from "@/lib/sentry/trace-options";
import { registerOTel } from "@vercel/otel";
import { captureLogs, runActionScenario } from "./trace-scenario";

let capture: ReturnType<typeof captureLogs>;

describe("trace context, Sentry DSN set", () => {
  beforeAll(() => {
    registerOTel({ serviceName: "opentab-test", spanProcessors: [] });
    Sentry.init({
      dsn: "https://public@sentry.invalid/1",
      tracesSampleRate: 0,
      ...sentryTraceOptions,
      // Nothing is captured in this test; belt and braces against network.
      beforeSend: () => null,
    });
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
    expect(result.traceparent).toContain(`-${result.rootTraceId}-`);
  });

  it("keeps two parallel requests apart", async () => {
    capture = captureLogs();
    const [a, b] = await Promise.all([
      runActionScenario(),
      runActionScenario(),
    ]);
    expect(a.rootTraceId).not.toBe(b.rootTraceId);
    for (const id of [a.rootTraceId, b.rootTraceId]) {
      expect(capture.lines.filter((l) => l.traceId === id)).toHaveLength(3);
    }
  });
});
