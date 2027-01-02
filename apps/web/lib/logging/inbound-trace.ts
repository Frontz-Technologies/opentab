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
 * Node emits `http.server.request.start` first, so SDK hooks never see the
 * headers; `rawHeaders` stays. Safe to repeat.
 */
export function stripInboundTraceHeaders(): void {
  if (subscribed) return;
  subscribed = true;
  subscribe("http.server.request.start", removeTraceHeaders);
}
