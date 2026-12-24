import { findAiLimitError } from "@/lib/ai-usage";

/** Message codes for a failed AI connection test; the UI translates them. */
export type AiConnectionErrorCode =
  | "unreachable"
  | "auth_failed"
  | "model_unknown"
  | "no_tools"
  | "output_limit"
  | "no_credit"
  | "provider_rate_limited"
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
  finishReason?: string;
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

// Billing words: OpenAI says `insufficient_quota` or `credit_balance_exhausted`
// in `error.code` (it also uses 429 for them), Anthropic 402 `billing_error`.
const CREDIT_WORDS = /insufficient_quota|credit|billing|balance|spend.?limit/i;
const RATE_CODES = /rate_limit_exceeded|slow_down/i;
// A model the account cannot use: OpenAI says `model_not_found` (404, and a
// 403 for a project without access), OpenRouter "not a valid model ID".
const MODEL_GONE =
  /model_not_found|not a valid model|(does not exist|not have access)[^"]{0,40}model|model[^"]{0,60}(does not exist|not found)/i;
// OpenRouter's 404 for a model without tool endpoints reads "No endpoints
// found that support tool use"; its public docs do not quote it.
const TOOL_WORDS = /tool|function.?call/i;

function classifyStatus(err: ErrorLike): AiConnectionErrorCode {
  const body = err.responseBody ?? "";
  const status = err.statusCode;
  if (status === 402) return "no_credit";
  if (status === 429) {
    const credit = CREDIT_WORDS.test(body) && !RATE_CODES.test(body);
    return credit ? "no_credit" : "provider_rate_limited";
  }
  // A refused `tool_choice` says nothing about the model's tool support.
  const toolsStatus = status === 400 || status === 404 || status === 422;
  if (toolsStatus && TOOL_WORDS.test(body) && !/tool_choice/i.test(body)) {
    return "no_tools";
  }
  if (status === 404 && /model|No endpoints found/i.test(body)) {
    return "model_unknown";
  }
  if ((status === 400 || status === 403) && MODEL_GONE.test(body)) {
    return "model_unknown";
  }
  if (isKeyRefusal(err)) return "auth_failed";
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
  if (err.name === "AI_ToolChoiceViolationError") {
    // Cut at the output limit is the test's limit, not the model's failing.
    return err.finishReason === "length" ? "output_limit" : "no_tools";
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
