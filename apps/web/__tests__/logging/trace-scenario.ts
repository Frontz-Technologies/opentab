import { context, propagation, trace } from "@opentelemetry/api";
import { vi } from "vitest";
import { createLogger } from "@/lib/logging";

const log = createLogger("trace-scenario");

export interface LoggedLine {
  traceId?: string;
  event?: string;
  msg?: string;
}

export interface ScenarioResult {
  rootTraceId: string;
  traceparent: string | undefined;
}

/** Collects the JSON lines the logger writes to console.log. */
export function captureLogs(): { lines: LoggedLine[]; restore: () => void } {
  const lines: LoggedLine[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((l: string) => {
    lines.push(JSON.parse(l) as LoggedLine);
  });
  return { lines, restore: () => spy.mockRestore() };
}

/** Stand-in for the line in enqueue() that copies the context into job data. */
async function fakeEnqueue(): Promise<string | undefined> {
  await new Promise((r) => setTimeout(r, 1));
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  log.info("job enqueued");
  return carrier.traceparent;
}

/**
 * Mimics what Next does for a server action: a root span around the handler,
 * which awaits, logs, enqueues and logs again.
 */
export function runActionScenario(): Promise<ScenarioResult> {
  return trace
    .getTracer("trace-scenario")
    .startActiveSpan("POST /invoices", async (span) => {
      log.info("action started");
      await new Promise((r) => setTimeout(r, Math.random() * 5));
      const traceparent = await fakeEnqueue();
      await Promise.resolve();
      log.info("action finished");
      const rootTraceId = span.spanContext().traceId;
      span.end();
      return { rootTraceId, traceparent };
    });
}
