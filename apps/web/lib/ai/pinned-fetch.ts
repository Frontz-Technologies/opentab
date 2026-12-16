import { Readable } from "node:stream";
import { SafeFetchError, safeFetchStream } from "@/lib/net-safety";
import { isPrivateBaseUrlAllowed } from "./base-url";

// Time allowed to receive the response head. A non-streaming completion only
// answers once the model has finished, so this is generous.
const RESPONSE_HEAD_TIMEOUT_MS = 180_000;

// Longest silence allowed between body chunks, streaming or not.
const BODY_IDLE_TIMEOUT_MS = 60_000;

// Caps and total time per body. The upstream host is chosen by an org admin,
// so no response may grow or last without bound, whatever its Content-Type.
// A request that asked for a stream (`"stream": true`) gets the larger ones;
// the response header is not trusted to say what the body is.
const MAX_BUFFERED_BODY_BYTES = 10 * 1024 * 1024;
const MAX_BUFFERED_BODY_MS = 5 * 60_000;
const MAX_STREAMED_BODY_BYTES = 64 * 1024 * 1024;
const MAX_STREAMED_BODY_MS = 10 * 60_000;

// Responses that must not carry a body in the Response constructor.
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = NonNullable<Parameters<typeof fetch>[1]>;

// The AI SDK always passes a URL string. A `Request` object would carry its
// own method, headers and body, which this adapter does not read, so refuse it
// rather than silently drop them.
function requestUrl(input: FetchInput): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  throw new Error("Unsupported request input type");
}

function requestBody(body: FetchInit["body"]): string | Buffer | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  throw new Error("Unsupported request body type");
}

function requestMethod(method: string | undefined): "GET" | "POST" {
  const upper = (method ?? "GET").toUpperCase();
  if (upper !== "GET" && upper !== "POST") {
    throw new Error(`Unsupported request method: ${upper}`);
  }
  return upper;
}

function requestHeaders(
  init: FetchInit,
  body: string | Buffer | undefined,
): Record<string, string> {
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  if (body !== undefined && !("content-length" in headers)) {
    headers["content-length"] = String(Buffer.byteLength(body));
  }
  return headers;
}

function responseHeaders(raw: Record<string, string | string[] | undefined>) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (Array.isArray(value)) value.forEach((v) => headers.append(name, v));
    else if (value !== undefined) headers.set(name, value);
  }
  return headers;
}

export interface PinnedFetchLimits {
  idleTimeoutMs?: number;
  maxBufferedBytes?: number;
  maxBufferedMs?: number;
  maxStreamedBytes?: number;
  maxStreamedMs?: number;
}

// How much of each end of the request body is searched for the stream flag.
// The body can be several MB of base64, so it is not parsed.
const STREAM_FLAG_WINDOW_BYTES = 4096;
const STREAM_FLAG = /"stream"\s*:\s*true/;

/**
 * True when the JSON request body asks for a streamed response. Looks for
 * `"stream": true` in the first and last few KB. A miss only means the
 * smaller caps apply, so the failure direction is safe.
 */
function wantsStream(body: string | Buffer | undefined): boolean {
  if (body === undefined) return false;
  const bytes = typeof body === "string" ? Buffer.from(body) : body;
  const head = bytes.subarray(0, STREAM_FLAG_WINDOW_BYTES).toString("latin1");
  if (STREAM_FLAG.test(head)) return true;
  const tail = bytes.subarray(-STREAM_FLAG_WINDOW_BYTES).toString("latin1");
  return STREAM_FLAG.test(tail);
}

/** Rejects if the next chunk takes longer than `ms`. */
function nextWithin<T>(
  next: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SafeFetchError(message)), ms);
  });
  return Promise.race([next, stalled]).finally(() => clearTimeout(timer));
}

interface BodyLimits {
  idleMs: number;
  maxBytes: number;
  maxMs: number;
}

/**
 * Passes the body through while enforcing the idle timeout, a byte cap
 * counted as chunks arrive and a total time limit. Any limit destroys the
 * upstream socket and fails the read. The deadline is checked only while a
 * chunk is awaited, and it also counts time the consumer is paused.
 */
async function* guardBody(
  source: Readable,
  { idleMs, maxBytes, maxMs }: BodyLimits,
): AsyncGenerator<Buffer> {
  const chunks = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const deadline = Date.now() + maxMs;
  let total = 0;
  try {
    for (;;) {
      const remaining = deadline - Date.now();
      const stalledFirst = remaining > idleMs;
      const next = await nextWithin(
        chunks.next(),
        Math.max(0, Math.min(idleMs, remaining)),
        stalledFirst
          ? "Request timed out: response stalled"
          : "Request timed out: response too slow",
      );
      if (next.done) return;
      total += next.value.length;
      if (total > maxBytes) {
        throw new SafeFetchError("Response too large");
      }
      yield next.value;
    }
  } finally {
    source.destroy();
  }
}

/**
 * A `fetch` for the AI SDK that sends every request through `safeFetchStream`:
 * the host is resolved and checked on each call, the socket connects to the
 * checked address (so DNS rebinding after the save-time check cannot reach an
 * internal host), and redirects are refused. Private addresses and `http:`
 * are allowed only when the deployment opts in via `AI_ALLOW_PRIVATE_BASE_URL`.
 */
export function createPinnedFetch(
  limits: PinnedFetchLimits = {},
): typeof fetch {
  return async (input, init = {}) => {
    const body = requestBody(init.body);
    const res = await safeFetchStream(requestUrl(input), {
      method: requestMethod(init.method),
      headers: requestHeaders(init, body),
      body,
      signal: init.signal ?? undefined,
      maxRedirects: 0,
      allowPrivate: isPrivateBaseUrlAllowed(),
      timeoutMs: RESPONSE_HEAD_TIMEOUT_MS,
    });
    const nullBody = NULL_BODY_STATUSES.has(res.status);
    if (nullBody) res.body.resume();
    const streaming = wantsStream(body);
    const guarded = nullBody
      ? null
      : Readable.from(
          guardBody(res.body, {
            idleMs: limits.idleTimeoutMs ?? BODY_IDLE_TIMEOUT_MS,
            maxBytes: streaming
              ? (limits.maxStreamedBytes ?? MAX_STREAMED_BODY_BYTES)
              : (limits.maxBufferedBytes ?? MAX_BUFFERED_BODY_BYTES),
            maxMs: streaming
              ? (limits.maxStreamedMs ?? MAX_STREAMED_BODY_MS)
              : (limits.maxBufferedMs ?? MAX_BUFFERED_BODY_MS),
          }),
        );
    return new Response(
      guarded ? (Readable.toWeb(guarded) as ReadableStream) : null,
      {
        status: res.status,
        headers: responseHeaders(res.headers),
      },
    );
  };
}
