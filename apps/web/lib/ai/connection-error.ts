import { findAiLimitError } from "@/lib/ai-usage";

/** Message codes for a failed AI connection test; the UI translates them. */
export type AiConnectionErrorCode =
  | "unreachable"
  | "auth_failed"
  | "model_unknown"
  | "no_tools"
  | "bad_response"
  | "blocked_address"
  | "redirect"
  | "timeout"
  | "budget_exceeded"
  | "ai_config"
  | "failed";

type ErrorLike = {
  name?: string;
  message?: string;
  code?: string;
  statusCode?: number;
  responseBody?: string;
  cause?: unknown;
  lastError?: unknown;
};

const UNREACHABLE_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);

const TIMEOUT_CODES = new Set(["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"]);

// Retry wrappers and fetch failures hide the real error one or two levels down.
function unwrap(error: unknown): ErrorLike[] {
  const chain: ErrorLike[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth++) {
    if (typeof current !== "object") break;
    const err = current as ErrorLike;
    chain.push(err);
    current = err.lastError ?? err.cause;
  }
  return chain;
}

// Google answers 400, not 401, for a key it does not know.
function isKeyRefusal(err: ErrorLike): boolean {
  if (err.statusCode === 401 || err.statusCode === 403) return true;
  return (
    err.statusCode === 400 &&
    /API_KEY_INVALID|API key not valid/i.test(err.responseBody ?? "")
  );
}

// Providers say it in their own words: a body about tools, or about the model.
function classifyStatus(err: ErrorLike): AiConnectionErrorCode {
  if (isKeyRefusal(err)) return "auth_failed";
  const body = err.responseBody ?? "";
  const status = err.statusCode;
  if ((status === 400 || status === 422) && /tool|function.?call/i.test(body)) {
    return "no_tools";
  }
  if ((status === 404 || status === 400) && /model/i.test(body)) {
    return "model_unknown";
  }
  return "bad_response";
}

function classifyOne(err: ErrorLike): AiConnectionErrorCode | null {
  if (err.name === "UnsafeAddressError") return "blocked_address";
  if (err.name === "SafeFetchError") {
    if (/timed out/i.test(err.message ?? "")) return "timeout";
    if (/redirects are not allowed/i.test(err.message ?? "")) return "redirect";
    return /too large/i.test(err.message ?? "")
      ? "bad_response"
      : "blocked_address";
  }
  if (err.name === "AbortError" || err.name === "TimeoutError") {
    return "timeout";
  }
  if (typeof err.statusCode === "number") {
    return classifyStatus(err);
  }
  if (err.code && TIMEOUT_CODES.has(err.code)) return "timeout";
  if (err.code && UNREACHABLE_CODES.has(err.code)) return "unreachable";
  if (
    /NoObjectGenerated|TypeValidation|JSONParse|InvalidResponse/.test(
      err.name ?? "",
    )
  ) {
    return "bad_response";
  }
  return null;
}

/**
 * Maps a test-call error to a fixed set of codes. Raw messages can leak the
 * endpoint's response body or host details.
 */
export function classifyAiConnectionError(
  error: unknown,
): AiConnectionErrorCode {
  const limit = findAiLimitError(error);
  if (limit) {
    return limit.code === "ai_budget_exceeded"
      ? "budget_exceeded"
      : "ai_config";
  }
  for (const err of unwrap(error)) {
    const code = classifyOne(err);
    if (code) return code;
  }
  return "failed";
}
