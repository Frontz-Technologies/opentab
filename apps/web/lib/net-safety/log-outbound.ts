import { createLogger } from "@/lib/logging";

const log = createLogger("net-safety");

export type OutboundResult = { status: number } | { error: unknown };

/**
 * Logs an outbound HTTP request with safe metadata only: host (of the URL
 * asked for, not after a redirect), method, status and duration. Never the
 * path, query string, headers, body or an error message (it can contain the
 * URL).
 *
 * `startedAt` is a `performance.now()` value taken before the request.
 */
export function logOutbound(
  url: string,
  method: string,
  startedAt: number,
  result: OutboundResult,
): void {
  const durationMs = Math.round(performance.now() - startedAt);

  let host: string;
  try {
    host = new URL(url).host;
  } catch {
    host = "invalid";
  }

  if ("status" in result) {
    log.info("outbound request", {
      event: "http.out",
      host,
      method,
      status: result.status,
      durationMs,
    });
  } else {
    const errorName =
      result.error instanceof Error ? result.error.name : "unknown";
    log.warn("outbound request failed", {
      event: "http.out",
      host,
      method,
      durationMs,
      errorName,
    });
  }
}
