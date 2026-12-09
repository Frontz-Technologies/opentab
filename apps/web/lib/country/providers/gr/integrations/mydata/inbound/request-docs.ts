import {
  AllowlistError,
  assertOverrideListed,
  MYDATA_API_BASE_URL_ENV,
  resolveBaseUrl,
  safeFetch,
  SafeFetchError,
} from "@/lib/net-safety";
import { createLogger } from "@/lib/logging";
import { MYDATA_BASE_URLS } from "../endpoints";
import type { MyDataConfig } from "../types";
import { MydataInboundError } from "./errors";
import { parseRequestedDoc } from "./parser";
import {
  buildRequestQuery,
  type MydataReadOperation,
  type RequestDocsQuery,
} from "./request-query";
import { parseRetryAfter } from "./retry-after";
import type { RequestedDocPage } from "./types";

const log = createLogger("mydata-inbound");

/** Constants for every call; tune after a real sandbox page. */
export const REQUEST_LIMITS = {
  timeoutMs: 15_000,
  maxBytes: 16 * 1024 * 1024,
  maxAttempts: 3,
  maxWaitMs: 60_000,
  baseBackoffMs: 1_000,
  defaultMaxPages: 100,
} as const;

const RETRIED_STATUSES = new Set([429, 500, 502, 503, 504]);

export interface RequestOptions {
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Returns a number in [0, 1); injectable for tests. */
  random?: () => number;
}

export interface PageIteratorOptions extends RequestOptions {
  /** Stop after this many pages; the last page's `continuation` is the resume point. */
  maxPages?: number;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function printableAscii(value: string): boolean {
  return /^[\x20-\x7e]+$/.test(value);
}

function buildUrl(
  config: MyDataConfig,
  operation: MydataReadOperation,
  query: RequestDocsQuery,
): string {
  // The base is the default or the operator's env override; the path is fixed
  // and only the validated query string varies.
  const base = resolveBaseUrl(
    MYDATA_API_BASE_URL_ENV,
    MYDATA_BASE_URLS[config.environment],
  );
  // Same rule as the startup check, so a path that skipped boot still cannot
  // send the keys to an unlisted override.
  assertOverrideListed(MYDATA_API_BASE_URL_ENV);
  return `${base}/${operation}?${buildRequestQuery(query)}`;
}

/** Maps a transport failure to an error. Never keeps the original message. */
function transportError(err: unknown): MydataInboundError {
  // A bad allowlist is a setup fault, not a network one: do not retry it.
  if (err instanceof AllowlistError) {
    return new MydataInboundError("server_error");
  }
  if (err instanceof SafeFetchError) {
    if (err.message === "Request timed out") {
      return new MydataInboundError("timeout");
    }
    if (err.message === "Response too large") {
      return new MydataInboundError("too_large");
    }
    if (err.message === "Too many redirects") {
      return new MydataInboundError("redirect");
    }
  }
  return new MydataInboundError("network");
}

function statusError(
  status: number,
  retryAfterMs: number | null,
): MydataInboundError {
  const details = { status };
  if (status === 401 || status === 403) {
    return new MydataInboundError("auth", details);
  }
  if (status === 400) return new MydataInboundError("bad_request", details);
  if (status === 404) {
    return new MydataInboundError("endpoint_not_found", details);
  }
  if (status >= 300 && status < 400) {
    return new MydataInboundError("redirect", details);
  }
  if (status === 429) {
    return new MydataInboundError("rate_limited", {
      status,
      ...(retryAfterMs !== null ? { retryAfterMs } : {}),
    });
  }
  return new MydataInboundError("server_error", details);
}

function isRetryable(err: MydataInboundError): boolean {
  if (err.code === "timeout" || err.code === "network") return true;
  return err.status !== undefined && RETRIED_STATUSES.has(err.status);
}

function backoffMs(attempt: number, random: () => number): number {
  const base = REQUEST_LIMITS.baseBackoffMs * 2 ** (attempt - 1);
  return Math.round(base * (1 + 0.25 * random()));
}

/** One attempt. Returns the parsed page or throws a `MydataInboundError`. */
async function attemptOnce(
  config: MyDataConfig,
  url: string,
  now: () => number,
): Promise<
  | { page: RequestedDocPage }
  | { error: MydataInboundError; waitMs: number | null }
> {
  let res;
  try {
    res = await safeFetch(url, {
      method: "GET",
      headers: {
        "aade-user-id": config.aadeUserId,
        "ocp-apim-subscription-key": config.subscriptionKey,
        Accept: "text/plain",
      },
      maxRedirects: 0,
      allowListedHosts: true,
      timeoutMs: REQUEST_LIMITS.timeoutMs,
      maxBytes: REQUEST_LIMITS.maxBytes,
    });
  } catch (err) {
    return { error: transportError(err), waitMs: null };
  }

  const header = res.headers["retry-after"];
  const waitMs = parseRetryAfter(
    Array.isArray(header) ? header[0] : header,
    now(),
  );
  if (res.status !== 200) {
    return { error: statusError(res.status, waitMs), waitMs };
  }
  const encoding = res.headers["content-encoding"];
  if (
    typeof encoding === "string" &&
    encoding.trim() !== "" &&
    encoding.trim().toLowerCase() !== "identity"
  ) {
    return {
      error: new MydataInboundError("unsupported_encoding"),
      waitMs: null,
    };
  }
  // Parse failures are final: the same body would fail again.
  return { page: parseRequestedDoc(res.body) };
}

/**
 * Fetches and parses one page. GET only, to one of the two read operations.
 * Retries 429, 500, 502, 503, 504, timeouts and network errors (3 attempts).
 * A `Retry-After` above 60 s is not waited for: it throws `rate_limited`
 * with `retryAfterMs` so the caller can reschedule.
 */
export async function requestPage(
  config: MyDataConfig,
  operation: MydataReadOperation,
  query: RequestDocsQuery,
  options: RequestOptions = {},
): Promise<RequestedDocPage> {
  try {
    return await requestPageUnguarded(config, operation, query, options);
  } catch (err) {
    if (err instanceof MydataInboundError) throw err;
    // Whatever else broke, nothing from it (message, cause) is passed on.
    throw new MydataInboundError("server_error");
  }
}

async function requestPageUnguarded(
  config: MyDataConfig,
  operation: MydataReadOperation,
  query: RequestDocsQuery,
  options: RequestOptions,
): Promise<RequestedDocPage> {
  if (
    !printableAscii(config.aadeUserId) ||
    !printableAscii(config.subscriptionKey) ||
    !Object.hasOwn(MYDATA_BASE_URLS, config.environment)
  ) {
    throw new MydataInboundError("invalid_query");
  }
  const url = buildUrl(config, operation, query);
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;

  for (let attempt = 1; ; attempt++) {
    const outcome = await attemptOnce(config, url, now);
    if ("page" in outcome) return outcome.page;

    const { error, waitMs } = outcome;
    if (
      isRetryable(error) &&
      waitMs !== null &&
      waitMs > REQUEST_LIMITS.maxWaitMs
    ) {
      throw new MydataInboundError("rate_limited", {
        status: error.status,
        retryAfterMs: waitMs,
      });
    }
    if (!isRetryable(error) || attempt >= REQUEST_LIMITS.maxAttempts) {
      throw error;
    }
    log.warn("myDATA read retry", { operation, attempt, code: error.code });
    await sleep(waitMs ?? backoffMs(attempt, random));
  }
}

/**
 * Yields one page at a time; the caller stores it, then asks for the next.
 * Passes both continuation keys on, ends when none is returned, throws
 * `pagination_loop` when a pair repeats, and stops after `maxPages`.
 */
export async function* iteratePages(
  config: MyDataConfig,
  operation: MydataReadOperation,
  query: RequestDocsQuery,
  options: PageIteratorOptions = {},
): AsyncGenerator<RequestedDocPage> {
  const maxPages = options.maxPages ?? REQUEST_LIMITS.defaultMaxPages;
  const seen = new Set<string>();
  const keyOf = (c: { nextPartitionKey: string; nextRowKey: string }) =>
    JSON.stringify([c.nextPartitionKey, c.nextRowKey]);
  if (query.continuation) seen.add(keyOf(query.continuation));

  let current = query;
  for (let count = 0; count < maxPages; count++) {
    const page = await requestPage(config, operation, current, options);
    yield page;
    if (!page.continuation) return;
    const key = keyOf(page.continuation);
    if (seen.has(key)) throw new MydataInboundError("pagination_loop");
    seen.add(key);
    current = { ...query, continuation: page.continuation };
  }
}
