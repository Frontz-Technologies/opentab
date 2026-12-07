import { request } from "node:https";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { isIP } from "node:net";
import {
  assertPublicAddress,
  type PublicAddress,
} from "./assert-public-address";

export class SafeFetchError extends Error {
  name = "SafeFetchError";
}

export interface SafeFetchOptions {
  method?: "GET" | "HEAD" | "POST";
  headers?: Record<string, string>;
  body?: string | Buffer;
  /** Redirects to follow. Clamped to at most 5. */
  maxRedirects?: number;
  /** Response body cap in bytes. */
  maxBytes?: number;
  /** Total time for the whole call, redirects included. */
  timeoutMs?: number;
  /**
   * Ports a URL may use (a URL with no port counts as 443). Checked on the
   * first URL and on every redirect hop, before any DNS lookup or connection.
   * Not set: any port is allowed.
   */
  allowedPorts?: readonly number[];
}

export interface SafeFetchResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  /** Final URL after redirects. */
  url: string;
}

export const SAFE_FETCH_DEFAULTS = {
  maxRedirects: 5,
  maxBytes: 10 * 1024 * 1024,
  timeoutMs: 15_000,
} as const;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const CROSS_ORIGIN_STRIPPED = [
  "authorization",
  "cookie",
  "proxy-authorization",
];

function stripBrackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
}

function dropHeaders(
  headers: Record<string, string>,
  names: string[],
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([k]) => !names.includes(k.toLowerCase())),
  );
}

/** Rejects when the signal aborts, so a slow DNS lookup cannot outlive the deadline. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      work.catch(() => undefined);
      reject(new SafeFetchError("Request timed out"));
      return;
    }
    const onAbort = () => reject(new SafeFetchError("Request timed out"));
    signal.addEventListener("abort", onAbort, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Sends one request to an already validated address and returns the response head. */
function requestOnce(
  url: URL,
  hostname: string,
  target: PublicAddress,
  method: string,
  headers: Record<string, string>,
  body: string | Buffer | undefined,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname,
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        signal,
        // SNI and certificate checks stay bound to the original host name.
        servername: isIP(hostname) ? undefined : hostname,
        // Connect to the address we validated, never resolve again.
        lookup: (_host, options, cb) => {
          const callback = cb as (
            err: Error | null,
            address: unknown,
            family?: number,
          ) => void;
          if (options.all) {
            callback(null, [
              { address: target.address, family: target.family },
            ]);
          } else {
            callback(null, target.address, target.family);
          }
        },
      },
      resolve,
    );
    req.on("error", reject);
    req.end(body);
  });
}

async function readBody(
  res: IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  const declared = Number(res.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) {
    res.destroy();
    throw new SafeFetchError("Response too large");
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of res) {
    const buf = chunk as Buffer;
    total += buf.length;
    if (total > maxBytes) {
      res.destroy();
      throw new SafeFetchError("Response too large");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

interface RequestState {
  method: string;
  body: string | Buffer | undefined;
  headers: Record<string, string>;
}

/** Parses a URL and enforces the https-only, no-credentials rules. */
function parseSafeUrl(
  raw: string,
  allowedPorts: readonly number[] | undefined,
  base?: URL,
): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw, base);
  } catch {
    throw new SafeFetchError("Invalid URL");
  }
  if (parsed.protocol !== "https:") {
    throw new SafeFetchError("Only https URLs are allowed");
  }
  if (parsed.username || parsed.password) {
    throw new SafeFetchError("URL credentials are not allowed");
  }
  if (allowedPorts && !allowedPorts.includes(Number(parsed.port || 443))) {
    throw new SafeFetchError("URL port is not allowed");
  }
  return parsed;
}

/** State for the next hop: credentials leave on a new origin, POST becomes GET. */
function stateAfterRedirect(
  state: RequestState,
  from: URL,
  to: URL,
  status: number,
): RequestState {
  let { method, body, headers } = state;
  if (to.origin !== from.origin) {
    headers = dropHeaders(headers, CROSS_ORIGIN_STRIPPED);
  }
  if (
    status === 303 ||
    ((status === 301 || status === 302) && method === "POST")
  ) {
    method = "GET";
    body = undefined;
    headers = dropHeaders(headers, ["content-type", "content-length"]);
  }
  return { method, body, headers };
}

/**
 * HTTPS-only fetch for URLs that come from outside the app. Every hop
 * (the first request and each redirect) is checked: https scheme, no URL
 * credentials, and every DNS answer must be a public address. The socket
 * connects to the validated address, so a later DNS change cannot swap it.
 */
export async function safeFetch(
  url: string,
  opts: SafeFetchOptions = {},
): Promise<SafeFetchResponse> {
  const maxRedirects = Math.min(
    opts.maxRedirects ?? SAFE_FETCH_DEFAULTS.maxRedirects,
    SAFE_FETCH_DEFAULTS.maxRedirects,
  );
  const maxBytes = opts.maxBytes ?? SAFE_FETCH_DEFAULTS.maxBytes;
  const timeoutMs = opts.timeoutMs ?? SAFE_FETCH_DEFAULTS.timeoutMs;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let state: RequestState = {
    method: opts.method ?? "GET",
    body: opts.body,
    headers: { ...opts.headers },
  };
  let current = url;

  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const parsed = parseSafeUrl(current, opts.allowedPorts);
      const hostname = stripBrackets(parsed.hostname);
      const target = await untilAborted(
        assertPublicAddress(hostname),
        controller.signal,
      );
      const res = await requestOnce(
        parsed,
        hostname,
        target,
        state.method,
        state.headers,
        state.body,
        controller.signal,
      );

      const location = res.headers.location;
      const status = res.statusCode ?? 0;
      if (!REDIRECT_STATUSES.has(status) || !location) {
        const data = await readBody(res, maxBytes);
        return { status, headers: res.headers, body: data, url: current };
      }

      res.resume();
      if (hop === maxRedirects) {
        throw new SafeFetchError("Too many redirects");
      }
      const next = parseSafeUrl(location, opts.allowedPorts, parsed);
      state = stateAfterRedirect(state, parsed, next, status);
      current = next.toString();
    }
    throw new SafeFetchError("Too many redirects");
  } catch (err) {
    if (controller.signal.aborted) {
      throw new SafeFetchError("Request timed out");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
