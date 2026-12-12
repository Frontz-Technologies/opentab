import { subscribe } from "node:diagnostics_channel";
import type { IncomingMessage } from "node:http";

/** Headers that carry a trace id or trace baggage from the caller. */
const TRACE_HEADERS = [
  "traceparent",
  "tracestate",
  "x-trace-id",
  "sentry-trace",
  "baggage",
];

let subscribed = false;

function removeTraceHeaders(message: unknown): void {
  const request = (message as { request?: IncomingMessage }).request;
  if (!request) return;
  for (const name of TRACE_HEADERS) delete request.headers[name];
}

/**
 * Removes the caller's trace headers from every incoming HTTP request before
 * any other code reads them. Node publishes `http.server.request.start`
 * before it emits `request`, so SDK request hooks see no trace context. The
 * trace id then comes only from the middleware, which forwards its own
 * `traceparent`. Only `request.headers` is cleaned, not `rawHeaders`. Safe
 * to call more than once.
 */
export function stripInboundTraceHeaders(): void {
  if (subscribed) return;
  subscribed = true;
  subscribe("http.server.request.start", removeTraceHeaders);
}
