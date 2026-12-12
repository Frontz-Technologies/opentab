/**
 * Trace headers for the edge middleware. No Node imports: this runs in the
 * edge runtime.
 *
 * A trace id sent by a client is never used. The middleware drops the three
 * inbound headers, makes a fresh id and forwards it to Next as `traceparent`
 * (Next opens its request span from that header), and echoes it back as
 * `x-trace-id`.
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
