import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { trace } from "@opentelemetry/api";
import { registerOTel } from "@vercel/otel";
import { createLogger } from "@/lib/logging";
import { captureLogs } from "./trace-scenario";

let capture: ReturnType<typeof captureLogs>;
const log = createLogger("invoices");

describe("log line fields", () => {
  beforeAll(() => {
    registerOTel({ serviceName: "opentab-test", spanProcessors: [] });
  });
  afterEach(() => capture?.restore());

  it("has event, msg and module on every line, event derived from msg", () => {
    capture = captureLogs();
    log.info("Receipt uploaded!");
    expect(capture.lines[0]).toMatchObject({
      level: "info",
      event: "invoices.receipt-uploaded",
      msg: "Receipt uploaded!",
      module: "invoices",
    });
  });

  it("uses a caller event and passes orgId and errorCode through", () => {
    capture = captureLogs();
    log.info("x", {
      event: "job.done",
      orgId: "org-1",
      errorCode: "job.failed",
    });
    expect(capture.lines[0]).toMatchObject({
      event: "job.done",
      orgId: "org-1",
      errorCode: "job.failed",
    });
  });

  it("ignores a traceId given by the caller", async () => {
    capture = captureLogs();
    const forged = "f".repeat(32);
    await trace.getTracer("t").startActiveSpan("req", async (span) => {
      log.info("x", { traceId: forged });
      expect(capture.lines[0].traceId).toBe(span.spanContext().traceId);
      span.end();
    });
    expect(capture.lines[0].traceId).not.toBe(forged);
  });

  it("drops a caller traceId when no span is active", () => {
    capture = captureLogs();
    log.info("x", { traceId: "f".repeat(32) });
    expect(capture.lines[0].traceId).toBeUndefined();
  });

  it("still redacts secrets", () => {
    capture = captureLogs();
    log.info("x", { apiKey: "k" });
    expect(capture.lines[0]).toMatchObject({ apiKey: "[REDACTED]" });
  });

  it("keeps the fixed fields when caller data uses the same names", () => {
    capture = captureLogs();
    log.info("real message", {
      level: "error",
      module: "other",
      msg: "other message",
      ts: "1970-01-01T00:00:00.000Z",
    });
    expect(capture.lines[0]).toMatchObject({
      level: "info",
      module: "invoices",
      msg: "real message",
    });
    expect((capture.lines[0] as { ts?: string }).ts).not.toBe(
      "1970-01-01T00:00:00.000Z",
    );
  });
});
