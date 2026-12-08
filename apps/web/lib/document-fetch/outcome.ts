import type { FetchOutcome } from "./fetch-pdf";

const HOUR_MS = 60 * 60 * 1000;
/** Wait after transient failure 1, 2, 3 and 4. The fifth ends in `failed`. */
const TRANSIENT_DELAYS_MS = [1, 6, 24, 72].map((h) => h * HOUR_MS);
const NOT_THERE_YET_ATTEMPTS = 2;
const NOT_THERE_YET_DELAY_MS = 24 * HOUR_MS;

export type PdfDecision =
  | { state: "fetched" }
  | { state: "blocked" | "unavailable" | "failed"; reason: string }
  | { state: "pending"; reason: string; delayMs: number };

/**
 * The retry table. `attempts` counts the request just made. Terminal at once:
 * blocked links, login pages, 401/403, too large, not a PDF. "Not there yet"
 * (404/410, a page without a link) gets one more try a day later, then
 * `unavailable`. Transient trouble (timeout, network, 5xx, 429) is tried five
 * times, then `failed`.
 */
export function classifyOutcome(
  out: FetchOutcome,
  attempts: number,
): PdfDecision {
  switch (out.kind) {
    case "pdf":
      return { state: "fetched" };
    case "blocked":
      return { state: "blocked", reason: out.reason };
    case "too_large":
      return { state: "unavailable", reason: "too_large" };
    case "not_a_pdf":
      return { state: "unavailable", reason: "not_a_pdf" };
    case "login_required":
      return { state: "unavailable", reason: "login_required" };
    case "ambiguous_links":
      return { state: "unavailable", reason: "ambiguous_links" };
    case "html":
      return notThereYet("html_no_pdf_link", attempts);
    case "http":
      if (out.status === 401 || out.status === 403) {
        return { state: "unavailable", reason: "login_required" };
      }
      if (out.status === 404 || out.status === 410) {
        return notThereYet("not_found", attempts);
      }
      if (out.status === 429 || out.status >= 500) {
        return transient(`http_${out.status}`, attempts, out.retryAfterSec);
      }
      return { state: "unavailable", reason: `http_${out.status}` };
    case "transient":
      return transient(out.reason, attempts);
  }
}

function notThereYet(reason: string, attempts: number): PdfDecision {
  return attempts >= NOT_THERE_YET_ATTEMPTS
    ? { state: "unavailable", reason }
    : { state: "pending", reason, delayMs: NOT_THERE_YET_DELAY_MS };
}

function transient(
  reason: string,
  attempts: number,
  retryAfterSec?: number,
): PdfDecision {
  if (attempts > TRANSIENT_DELAYS_MS.length) return { state: "failed", reason };
  const planned = TRANSIENT_DELAYS_MS[attempts - 1];
  const asked = retryAfterSec === undefined ? 0 : retryAfterSec * 1000;
  return { state: "pending", reason, delayMs: Math.max(planned, asked) };
}
