import type { NodeOptions } from "@sentry/nextjs";
import { beforeSend } from "./before-send";
import { sentryLogOptions } from "./log-options";
import { hostOnlyBreadcrumb, sentryTraceOptions } from "./trace-options";

/**
 * The one set of `Sentry.init` options for every runtime, redaction hooks
 * included. `enableOpenTelemetrySetup` is Node-only, so the edge takes the
 * breadcrumb hook and the empty propagation targets alone.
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
