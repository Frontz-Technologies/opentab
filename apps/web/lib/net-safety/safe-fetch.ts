import { request as httpRequest } from "node:http";
import { request } from "node:https";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { isIP } from "node:net";
import {
  assertPublicAddresses,
  type PublicAddress,
} from "./assert-public-address";
import { logOutbound } from "./log-outbound";
import {
  effectivePort,
  isListed,
  outboundAllowlist,
  type Allowlist,
} from "./allowlist";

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
  /** Caller abort signal. Aborting rejects with the signal's own error. */
  signal?: AbortSignal;
  /**
   * Self-hosted opt-in: allows http and private/loopback addresses; link-local
   * and cloud metadata stay blocked. Set from deployment config, never user
   * input.
   */
  allowPrivate?: boolean;
  /**
   * Allowed ports; no port counts as 80 (http) or 443 (https). Checked on the
   * first URL and each redirect hop, before DNS lookup or connect. Unset: any.
   */
  allowedPorts?: readonly number[];
  /**
   * Allow http and private/loopback for exact host:port in
   * OUTBOUND_ALLOWED_HOSTS; metadata and link-local stay blocked. Set from
   * deployment config only, never user, mail or provider input. A redirect into
   * a listed host needs the previous hop listed too.
   */
  allowListedHosts?: boolean;
  /**
   * Extra gate for every URL: the first one and each redirect hop. A hop it
   * refuses fails the call, so a redirect cannot leave the caller's own host
   * list. Unset: no extra gate.
   */
  hostAllowed?: (url: URL) => boolean;
  /**
   * Whose lookups these are (the organisation id): each key gets its own share
   * of the parallel name lookups, on every hop. A host the operator chose passes
   * `OPERATOR_LOOKUPS`.
   */
  lookupKey: string;
}

export interface SafeFetchResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  /** Final URL after redirects. */
  url: string;
}

export interface SafeFetchStreamResponse {
  status: number;
  headers: IncomingHttpHeaders;
  /** Unread response stream. The caller must consume or destroy it. */
  body: IncomingMessage;
  url: string;
}

const SAFE_FETCH_DEFAULTS = {
  maxRedirects: 5,
  maxBytes: 10 * 1024 * 1024,
  timeoutMs: 15_000,
} as const;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
// Headers that may follow a redirect to another origin. Everything else the
// caller set (credentials, API keys, custom headers) is dropped there.
const CROSS_ORIGIN_KEPT = [
  "accept",
  "accept-encoding",
  "accept-language",
  "content-type",
  "user-agent",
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

function keepHeaders(
  headers: Record<string, string>,
  names: string[],
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([k]) => names.includes(k.toLowerCase())),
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

/** A lookup that waited too long reads as a timeout, like any other. */
async function lookupTargets(
  hostname: string,
  opts: { allowPrivate: boolean; lookupKey: string; signal: AbortSignal },
): Promise<PublicAddress[]> {
  try {
    return await assertPublicAddresses(hostname, opts);
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === "ETIMEDOUT") {
      throw new SafeFetchError("Request timed out");
    }
    throw err;
  }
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
  const secure = url.protocol === "https:";
  const send = secure ? request : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(
      {
        hostname,
        port: url.port || (secure ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        // Without a shared agent node would send "Connection: close", and a
        // server that answers before it has read a large body then drops it.
        headers: { connection: "keep-alive", ...headers },
        signal,
        // A fresh connection per request: a pooled socket is keyed by name and
        // port, so it could be reused for an address this request did not check.
        agent: false,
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

// Connect failures only: no connection was made, so try the next address.
// Timeouts after connecting and aborts are excluded; a silent address uses the
// whole deadline, so no later address is tried.
const CONNECT_FAILURE_CODES = new Set([
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EADDRNOTAVAIL",
  "EAFNOSUPPORT",
]);

function isConnectFailure(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && CONNECT_FAILURE_CODES.has(code);
}

/**
 * Tries the validated addresses in resolver order. Only a failed connection
 * moves on to the next one; once any address connected, its outcome is final.
 */
async function requestFirstReachable(
  url: URL,
  hostname: string,
  targets: PublicAddress[],
  method: string,
  headers: Record<string, string>,
  body: string | Buffer | undefined,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  let lastError: unknown;
  for (const target of targets) {
    try {
      return await requestOnce(
        url,
        hostname,
        target,
        method,
        headers,
        body,
        signal,
      );
    } catch (err) {
      if (signal.aborted || !isConnectFailure(err)) throw err;
      lastError = err;
    }
  }
  throw lastError;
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

interface ParsedHop {
  url: URL;
  /** The URL is an allowlist entry and the chain so far was listed too. */
  listed: boolean;
}

interface ParseRules {
  allowPrivate: boolean;
  allowedPorts?: readonly number[];
  /** Set when the caller opted in; a hop may only be listed if it is. */
  allowlist?: Allowlist;
  /** The previous hop was listed (always true for the first hop). */
  chainListed: boolean;
  hostAllowed?: (url: URL) => boolean;
}

/** Parses a URL and enforces the https-only, no-credentials rules. */
function parseSafeUrl(
  raw: string,
  base: URL | undefined,
  rules: ParseRules,
): ParsedHop {
  let parsed: URL;
  try {
    parsed = new URL(raw, base);
  } catch {
    throw new SafeFetchError("Invalid URL");
  }
  if (rules.hostAllowed && !rules.hostAllowed(parsed)) {
    throw new SafeFetchError("URL host is not allowed");
  }
  const listed =
    rules.allowlist !== undefined &&
    rules.chainListed &&
    isListed(rules.allowlist, parsed);
  if (listed && base?.protocol === "https:" && parsed.protocol === "http:") {
    throw new SafeFetchError("Redirect from https to http is not allowed");
  }
  const httpAllowed =
    (rules.allowPrivate || listed) && parsed.protocol === "http:";
  if (parsed.protocol !== "https:" && !httpAllowed) {
    throw new SafeFetchError("Only https URLs are allowed");
  }
  if (parsed.username || parsed.password) {
    throw new SafeFetchError("URL credentials are not allowed");
  }
  if (
    rules.allowedPorts &&
    !rules.allowedPorts.includes(effectivePort(parsed))
  ) {
    throw new SafeFetchError("URL port is not allowed");
  }
  return { url: parsed, listed };
}

/** State for the next hop: only safe headers cross an origin, POST becomes GET. */
function stateAfterRedirect(
  state: RequestState,
  from: URL,
  to: URL,
  status: number,
): RequestState {
  let { method, body, headers } = state;
  if (to.origin !== from.origin) {
    headers = keepHeaders(headers, CROSS_ORIGIN_KEPT);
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

interface HopResult {
  res: IncomingMessage;
  url: string;
}

/**
 * Sends the request and follows redirects up to `maxRedirects`, validating
 * every hop. Returns the first non-redirect response head, body unread.
 */
async function openResponse(
  url: string,
  opts: SafeFetchOptions,
  maxRedirects: number,
  signal: AbortSignal,
): Promise<HopResult> {
  const allowPrivate = opts.allowPrivate === true;
  let state: RequestState = {
    method: opts.method ?? "GET",
    body: opts.body,
    headers: { ...opts.headers },
  };
  const allowlist = opts.allowListedHosts ? outboundAllowlist() : undefined;
  const rules = (chainListed: boolean): ParseRules => ({
    allowPrivate,
    allowedPorts: opts.allowedPorts,
    allowlist,
    chainListed,
    hostAllowed: opts.hostAllowed,
  });
  let current = url;
  let { url: parsed, listed } = parseSafeUrl(url, undefined, rules(true));

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const hostname = stripBrackets(parsed.hostname);
    const targets = await untilAborted(
      lookupTargets(hostname, {
        allowPrivate: allowPrivate || listed,
        lookupKey: opts.lookupKey,
        signal,
      }),
      signal,
    );
    const res = await requestFirstReachable(
      parsed,
      hostname,
      targets,
      state.method,
      state.headers,
      state.body,
      signal,
    );

    const location = res.headers.location;
    const status = res.statusCode ?? 0;
    if (!REDIRECT_STATUSES.has(status) || !location) {
      return { res, url: current };
    }

    res.destroy();
    if (hop === maxRedirects) {
      throw new SafeFetchError(
        maxRedirects === 0 ? "Redirects are not allowed" : "Too many redirects",
      );
    }
    const next = parseSafeUrl(location, parsed, rules(listed));
    state = stateAfterRedirect(state, parsed, next.url, status);
    parsed = next.url;
    current = next.url.toString();
    listed = next.listed;
  }
  throw new SafeFetchError("Too many redirects");
}

/** Timer plus optional caller signal, merged into one signal for the request. */
function startDeadline(timeoutMs: number, caller?: AbortSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const signal = caller
    ? AbortSignal.any([controller.signal, caller])
    : controller.signal;
  return {
    signal,
    timedOut: () => controller.signal.aborted,
    clear: () => clearTimeout(timer),
  };
}

function clampRedirects(requested: number | undefined): number {
  return Math.min(
    requested ?? SAFE_FETCH_DEFAULTS.maxRedirects,
    SAFE_FETCH_DEFAULTS.maxRedirects,
  );
}

/**
 * HTTPS-only fetch for URLs from outside the app. Each hop is checked: https
 * scheme, no URL credentials, and public DNS answers only. The socket connects
 * to the validated address, so DNS cannot swap it later.
 */
export async function safeFetch(
  url: string,
  opts: SafeFetchOptions,
): Promise<SafeFetchResponse> {
  const maxBytes = opts.maxBytes ?? SAFE_FETCH_DEFAULTS.maxBytes;
  const deadline = startDeadline(
    opts.timeoutMs ?? SAFE_FETCH_DEFAULTS.timeoutMs,
    opts.signal,
  );
  const startedAt = performance.now();
  const method = opts.method ?? "GET";

  try {
    const { res, url: finalUrl } = await openResponse(
      url,
      opts,
      clampRedirects(opts.maxRedirects),
      deadline.signal,
    );
    const data = await readBody(res, maxBytes);
    const status = res.statusCode ?? 0;
    logOutbound(url, method, startedAt, { status });
    return {
      status,
      headers: res.headers,
      body: data,
      url: finalUrl,
    };
  } catch (err) {
    const thrown = deadline.timedOut()
      ? new SafeFetchError("Request timed out")
      : err;
    logOutbound(url, method, startedAt, { error: thrown });
    throw thrown;
  } finally {
    deadline.clear();
  }
}

/**
 * Like safeFetch, but returns an unread stream with no size or time cap, for
 * long responses such as model output. timeoutMs bounds only the wait for the
 * response head; after that, cancel with the caller's signal.
 */
export async function safeFetchStream(
  url: string,
  opts: SafeFetchOptions,
): Promise<SafeFetchStreamResponse> {
  const deadline = startDeadline(
    opts.timeoutMs ?? SAFE_FETCH_DEFAULTS.timeoutMs,
    opts.signal,
  );
  const startedAt = performance.now();
  const method = opts.method ?? "GET";

  try {
    const { res, url: finalUrl } = await openResponse(
      url,
      opts,
      clampRedirects(opts.maxRedirects),
      deadline.signal,
    );
    const status = res.statusCode ?? 0;
    // Duration is time to the response head: the body streams on.
    logOutbound(url, method, startedAt, { status });
    return {
      status,
      headers: res.headers,
      body: res,
      url: finalUrl,
    };
  } catch (err) {
    const thrown = deadline.timedOut()
      ? new SafeFetchError("Request timed out")
      : err;
    logOutbound(url, method, startedAt, { error: thrown });
    throw thrown;
  } finally {
    deadline.clear();
  }
}
