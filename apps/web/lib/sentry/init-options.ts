import type { NodeOptions } from "@sentry/nextjs";
import { beforeSend } from "./before-send";
import { sentryLogOptions } from "./log-options";
import { hostOnlyBreadcrumb, sentryTraceOptions } from "./trace-options";

/**
 * The one set of `Sentry.init` options for every runtime: DSN, environment,
 * no tracing, no outbound trace headers, explicit `dataCollection`, and the
 * `beforeSend`, `beforeSendLog` and `beforeBreadcrumb` hooks. Each entry point
 * spreads it, so no runtime can start without the redaction hooks.
 * `enableOpenTelemetrySetup` is Node-only, so the edge takes the breadcrumb
 * hook and the empty propagation targets alone.
 */
export function sentryInitOptions(
  runtime: "nodejs" | "edge" | "worker",
): NodeOptions {
  const tracing =
    runtime === "edge"
      ? { tracePropagationTargets: [], beforeBreadcrumb: hostOnlyBreadcrumb }
      : sentryTraceOptions;
  return {
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV,
    tracesSampleRate: 0,
    ...tracing,
    ...sentryLogOptions,
    beforeSend,
  };
}
