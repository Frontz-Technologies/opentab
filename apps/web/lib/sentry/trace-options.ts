import type { NodeOptions } from "@sentry/nextjs";

/**
 * Sentry options that keep tracing out of the way of our own trace context
 * (OpenTelemetry registered in `instrumentation.ts`, trace id from the
 * middleware).
 *
 * - `enableOpenTelemetrySetup: false`: Sentry installs no tracer provider or
 *   propagator over ours.
 * - `tracePropagationTargets: []`: no trace headers go out on outbound
 *   requests.
 */
export const sentryTraceOptions = {
  enableOpenTelemetrySetup: false,
  tracePropagationTargets: [],
} satisfies Partial<NodeOptions>;
