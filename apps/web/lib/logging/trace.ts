import { trace } from "@opentelemetry/api";

/**
 * Trace id of the active OpenTelemetry span, undefined when none is active.
 * Context only: it is never exported anywhere.
 */
export function currentTraceId(): string | undefined {
  return trace.getActiveSpan()?.spanContext().traceId;
}
