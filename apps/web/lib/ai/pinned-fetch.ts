import { Readable } from "node:stream";
import { safeFetchStream } from "@/lib/net-safety";
import { isPrivateBaseUrlAllowed } from "./base-url";

// Time allowed to receive the response head. A non-streaming completion only
// answers once the model has finished, so this is generous.
const RESPONSE_HEAD_TIMEOUT_MS = 180_000;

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

/**
 * A `fetch` for the AI SDK that sends every request through `safeFetchStream`:
 * the host is resolved and checked on each call, the socket connects to the
 * checked address (so DNS rebinding after the save-time check cannot reach an
 * internal host), and redirects are refused. Private addresses and `http:`
 * are allowed only when the deployment opts in via `AI_ALLOW_PRIVATE_BASE_URL`.
 */
export function createPinnedFetch(): typeof fetch {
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
    return new Response(
      nullBody ? null : (Readable.toWeb(res.body) as ReadableStream),
      { status: res.status, headers: responseHeaders(res.headers) },
    );
  };
}
