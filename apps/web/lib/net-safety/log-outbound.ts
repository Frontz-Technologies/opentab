import { createLogger } from "@/lib/logging";

const log = createLogger("net-safety");

export type OutboundResult = { status: number } | { error: unknown };

/** Never log path, query, headers, body or error text: they may hold URLs. */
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
