import type { Breadcrumb, NodeOptions } from "@sentry/nextjs";

/**
 * Keeps Sentry out of our own trace context (OTel in instrumentation.ts, trace
 * id from middleware): no tracer provider, no outbound trace headers, and
 * outgoing-request breadcrumbs keep scheme and host only; console ones dropped.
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
