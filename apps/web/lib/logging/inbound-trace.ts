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
 * Strips the caller's trace headers before other code reads them. Node emits
 * http.server.request.start before request, so SDK hooks see none; the trace id
 * comes only from the middleware. Clears request.headers only, not rawHeaders.
 * Safe to call repeatedly.
 */
export function stripInboundTraceHeaders(): void {
  if (subscribed) return;
  subscribed = true;
  subscribe("http.server.request.start", removeTraceHeaders);
}
