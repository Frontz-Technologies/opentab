/**
 * Edge middleware trace headers; no Node imports. A client's trace id is never
 * used: inbound headers are dropped and a fresh id goes to Next as traceparent
 * and back as x-trace-id.
 */

export const TRACE_RESPONSE_HEADER = "x-trace-id";

/** Request headers a client could use to pick its own trace id. */
const INBOUND_TRACE_HEADERS = [
  "traceparent",
  "tracestate",
  TRACE_RESPONSE_HEADER,
];

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Random hex id of `bytes` bytes that is never all zero (invalid in W3C). */
function nonZeroId(bytes: number): string {
  let id = randomHex(bytes);
  while (/^0+$/.test(id)) id = randomHex(bytes);
  return id;
}

export interface PreparedTrace {
  /** Copy of the request headers: client trace headers removed, ours added. */
  requestHeaders: Headers;
  /** 32 hex characters. */
  traceId: string;
}

/** Strips client trace headers and stamps a fresh `traceparent`. */
export function prepareTrace(incoming: Headers): PreparedTrace {
  const requestHeaders = new Headers(incoming);
  for (const name of INBOUND_TRACE_HEADERS) requestHeaders.delete(name);
  const traceId = nonZeroId(16);
  requestHeaders.set("traceparent", `00-${traceId}-${nonZeroId(8)}-01`);
  return { requestHeaders, traceId };
}
