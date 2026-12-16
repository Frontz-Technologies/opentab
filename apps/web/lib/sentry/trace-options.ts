import type { Breadcrumb, NodeOptions } from "@sentry/nextjs";

/**
 * Sentry options that keep tracing out of the way of our own trace context
 * (OpenTelemetry registered in `instrumentation.ts`, trace id from the
 * middleware).
 *
 * - `enableOpenTelemetrySetup: false`: Sentry installs no tracer provider or
 *   propagator over ours.
 * - `tracePropagationTargets: []`: no trace headers go out on outbound
 *   requests.
 * - `beforeBreadcrumb`: breadcrumbs for outgoing requests keep the scheme and
 *   host only, like the `http.out` log event; console breadcrumbs are dropped.
 */
export function hostOnlyBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  // Console output is free text: remote events carry only scrubbed fields.
  if (breadcrumb.category === "console") return null;
  // Edge runtimes report outgoing requests as `fetch`.
  const outgoing =
    breadcrumb.category === "http" || breadcrumb.category === "fetch";
  if (!outgoing || !breadcrumb.data) return breadcrumb;
  const { url, ...rest } = breadcrumb.data;
  // Query, fragment, path and full-URL attributes (`url.query`, `http.query`...).
  for (const key of Object.keys(rest)) {
    if (/query|fragment|path|full/.test(key)) delete rest[key];
  }
  let origin: string | undefined;
  try {
    origin = typeof url === "string" ? new URL(url).origin : undefined;
  } catch {
    origin = undefined;
  }
  return { ...breadcrumb, data: origin ? { ...rest, url: origin } : rest };
}

export const sentryTraceOptions = {
  enableOpenTelemetrySetup: false,
  tracePropagationTargets: [],
  beforeBreadcrumb: hostOnlyBreadcrumb,
} satisfies Partial<NodeOptions>;
