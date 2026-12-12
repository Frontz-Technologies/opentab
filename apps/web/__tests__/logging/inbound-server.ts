import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { trace } from "@opentelemetry/api";
import * as Sentry from "@sentry/nextjs";
import { registerOTel } from "@vercel/otel";
import { sentryTraceOptions } from "@/lib/sentry/trace-options";

export const CLIENT_TRACE_ID = "0af7651916cd43dd8448eb211c80319c";

export const CLIENT_HEADERS = {
  traceparent: `00-${CLIENT_TRACE_ID}-b7ad6b7169203331-01`,
  tracestate: "vendor=x",
  "sentry-trace": `${CLIENT_TRACE_ID}-b7ad6b7169203331-1`,
  baggage: `sentry-trace_id=${CLIENT_TRACE_ID}`,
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
  registerOTel({ serviceName: "opentab-test", spanProcessors: [] });
  Sentry.init({
    dsn: "https://public@sentry.invalid/1",
    tracesSampleRate: 0,
    ...sentryOptions,
    beforeSend: () => null,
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
        get(upstreamUrl).finally(() => {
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
    upstreamHeaders,
    close: () =>
      new Promise<void>((resolve) =>
        app.close(() => upstream.close(() => resolve())),
      ),
  };
}

export { get };
