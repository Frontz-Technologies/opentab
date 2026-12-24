import {
  safeFetch,
  SafeFetchError,
  UnsafeAddressError,
} from "@/lib/net-safety";
import { findPdfLink } from "./html-links";
import { checkPdfUrl } from "./url-policy";
import { looksLikeHtml, looksLikePdf, MAX_PDF_BYTES } from "./pdf-check";

const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 20_000;
const MAX_RETRY_AFTER_SEC = 24 * 60 * 60;

/**
 * Only headers a provider host sees: no cookie, auth, referer, or org identity.
 * User-Agent is required; some hosts refuse requests without it.
 */
export const PROVIDER_REQUEST_HEADERS = {
  Accept: "application/pdf,text/html;q=0.5",
  "Accept-Encoding": "identity",
  "User-Agent": "OpenTab",
} as const;

export type FetchOutcome =
  | { kind: "pdf"; bytes: Buffer }
  | { kind: "html"; body: Buffer; url: string }
  | { kind: "blocked"; reason: string }
  | { kind: "not_a_pdf" }
  | { kind: "login_required" }
  | { kind: "ambiguous_links" }
  | { kind: "too_large" }
  | { kind: "http"; status: number; retryAfterSec?: number }
  | { kind: "transient"; reason: "timeout" | "network" };

/** Seconds from a `Retry-After` header (a number or a date), capped at 24 h. */
function parseRetryAfter(
  value: string | string[] | undefined,
): number | undefined {
  const text = Array.isArray(value) ? value[0] : value;
  if (!text) return undefined;
  const seconds = /^\d+$/.test(text.trim())
    ? Number(text)
    : (Date.parse(text) - Date.now()) / 1000;
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(Math.ceil(seconds), MAX_RETRY_AFTER_SEC);
}

function outcomeForError(err: unknown): FetchOutcome {
  if (err instanceof UnsafeAddressError) {
    return { kind: "blocked", reason: "unsafe_address" };
  }
  if (err instanceof SafeFetchError) {
    if (err.message === "Response too large") return { kind: "too_large" };
    if (err.message === "Request timed out") {
      return { kind: "transient", reason: "timeout" };
    }
    // Scheme, credentials, bad URL or too many redirects on some hop.
    return { kind: "blocked", reason: "unsafe_redirect" };
  }
  return { kind: "transient", reason: "network" };
}

/**
 * One guarded request. A PDF is returned only when its bytes pass
 * `looksLikePdf`; a web page is returned unread.
 */
async function fetchOnce(
  link: string,
  fetchImpl: typeof safeFetch,
  lookupKey: string,
): Promise<FetchOutcome> {
  const checked = checkPdfUrl(link);
  if (!checked.ok) return { kind: "blocked", reason: checked.reason };

  let res;
  try {
    res = await fetchImpl(checked.url, {
      method: "GET",
      headers: { ...PROVIDER_REQUEST_HEADERS },
      maxRedirects: MAX_REDIRECTS,
      allowedPorts: [443],
      maxBytes: MAX_PDF_BYTES,
      timeoutMs: TIMEOUT_MS,
      lookupKey,
    });
  } catch (err) {
    return outcomeForError(err);
  }

  // Redirect hops are checked by `safeFetch` for scheme and address; the
  // port and host-shape rules of the first link apply to where it ended too.
  if (!checkPdfUrl(res.url).ok) {
    return { kind: "blocked", reason: "unsafe_redirect" };
  }

  if (res.status !== 200) {
    return {
      kind: "http",
      status: res.status,
      retryAfterSec: parseRetryAfter(res.headers["retry-after"]),
    };
  }
  if (looksLikePdf(res.body)) return { kind: "pdf", bytes: res.body };
  const type = res.headers["content-type"];
  if (looksLikeHtml(res.body, Array.isArray(type) ? type[0] : type)) {
    return { kind: "html", body: res.body, url: res.url };
  }
  return { kind: "not_a_pdf" };
}

export interface PageHint {
  mark: string | null;
  number: string | null;
}

/**
 * Downloads the PDF behind one provider link through the guarded client. A web
 * page reply is searched one level deep for a same-site PDF link; a second page
 * is not followed. Stores nothing; links are never logged (they can act as
 * bearer tokens).
 */
export async function fetchPdf(
  link: string,
  fetchImpl: typeof safeFetch = safeFetch,
  /** The organisation the link belongs to: the key for its name lookups. */
  lookupKey: string,
  hint: PageHint = { mark: null, number: null },
): Promise<FetchOutcome> {
  const first = await fetchOnce(link, fetchImpl, lookupKey);
  if (first.kind !== "html") return first;

  const found = findPdfLink(first.body, first.url, hint);
  if (found.kind === "login") return { kind: "login_required" };
  if (found.kind === "ambiguous") return { kind: "ambiguous_links" };
  if (found.kind === "none") return first;

  const second = await fetchOnce(found.url, fetchImpl, lookupKey);
  return second.kind === "html" ? { kind: "not_a_pdf" } : second;
}
