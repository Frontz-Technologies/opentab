import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { trace } from "@opentelemetry/api";
import * as Sentry from "@sentry/nextjs";
import { registerOTel } from "@vercel/otel";
import { sentryTraceOptions } from "@/lib/sentry/trace-options";
import { withTraceTag } from "@/lib/sentry/trace-tag";

export const CLIENT_TRACE_ID = "0af7651916cd43dd8448eb211c80319c";

export const CLIENT_HEADERS = {
  traceparent: `00-${CLIENT_TRACE_ID}-b7ad6b7169203331-01`,
  tracestate: "vendor=x",
  "sentry-trace": `${CLIENT_TRACE_ID}-b7ad6b7169203331-1`,
  baggage: `sentry-trace_id=${CLIENT_TRACE_ID}`,
  "x-trace-id": "client-chosen",
};

export interface Seen {
  /** Trace id of the span active when the handler starts, if any. */
  activeTraceId: string | undefined;
  isolationScope: unknown;
  headers: Record<string, string | string[] | undefined>;
}

export interface TestServers {
  app: string;
  /** What the handler saw, per request, in order. */
  seen: Seen[];
  /** Headers of each request the handler sent on to the second server. */
  upstreamHeaders: Record<string, string | string[] | undefined>[];
  /** Errors the handler captured, after the trace tag (as in instrumentation.ts). */
  events: Sentry.ErrorEvent[];
  /** Breadcrumbs, after the `beforeBreadcrumb` option. */
  breadcrumbs: Sentry.Breadcrumb[];
  close: () => Promise<void>;
}

function listen(server: Server): Promise<string> {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    ),
  );
}

function get(url: string, headers: Record<string, string> = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    request(url, { headers }, (res) => {
      res.resume();
      res.on("end", resolve);
    })
      .on("error", reject)
      .end();
  });
}

/** Sentry and OpenTelemetry set up like instrumentation.ts, plus two servers. */
export async function startServers(
  sentryOptions: Record<string, unknown> = sentryTraceOptions,
): Promise<TestServers> {
  const events: Sentry.ErrorEvent[] = [];
  const breadcrumbs: Sentry.Breadcrumb[] = [];
  registerOTel({ serviceName: "opentab-test", spanProcessors: [] });
  Sentry.init({
    dsn: "https://public@sentry.invalid/1",
    tracesSampleRate: 0,
    ...sentryOptions,
    // No network: events are captured in `beforeSend`, nothing is sent.
    transport: () => ({
      send: async () => ({}),
      flush: async () => true,
    }),
    beforeSend: (event) => {
      events.push(withTraceTag(event));
      return null;
    },
    beforeBreadcrumb: (breadcrumb, hint) => {
      const out = sentryOptions.beforeBreadcrumb
        ? (
            sentryOptions.beforeBreadcrumb as (
              b: Sentry.Breadcrumb,
              h?: unknown,
            ) => Sentry.Breadcrumb | null
          )(breadcrumb, hint)
        : breadcrumb;
      if (out) breadcrumbs.push(out);
      return out;
    },
  });

  const upstreamHeaders: TestServers["upstreamHeaders"] = [];
  const upstream = createServer((req, res) => {
    upstreamHeaders.push(req.headers);
    res.end("ok");
  });
  const upstreamUrl = await listen(upstream);

  const seen: Seen[] = [];
  const app = createServer((req, res) => {
    seen.push({
      activeTraceId: trace.getActiveSpan()?.spanContext().traceId,
      isolationScope: Sentry.getIsolationScope(),
      headers: req.headers,
    });
    // Inside a span, so a propagating client would add its headers.
    trace
      .getTracer("test")
      .startActiveSpan("handler", (span) =>
        get(`${upstreamUrl}/private/path?token=abc`).finally(() => {
          Sentry.captureException(new Error(`handler failed ${seen.length}`));
          span.end();
          res.end("ok");
        }),
      )
      .catch(() => res.end("error"));
  });
  const appUrl = await listen(app);

  return {
    app: appUrl,
    seen,
    events,
    breadcrumbs,
    upstreamHeaders,
    close: () =>
      new Promise<void>((resolve) =>
        app.close(() => upstream.close(() => resolve())),
      ),
  };
}

export { get };
