import { trace } from "@opentelemetry/api";

/**
 * Trace id of the active OpenTelemetry span, or undefined when none is
 * active (no request span, or OpenTelemetry not registered). Context only:
 * nothing is exported anywhere.
 */
export function currentTraceId(): string | undefined {
  return trace.getActiveSpan()?.spanContext().traceId;
}
