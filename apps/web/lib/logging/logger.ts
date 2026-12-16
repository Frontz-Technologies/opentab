/**
 * Structured logger for OpenTab server-side operations.
 *
 * Design principles:
 * - Structured JSON output for machine parsing (Sentry, Datadog, etc.)
 * - Log levels: debug, info, warn, error
 * - Context-scoped via createLogger("module-name")
 * - Never logs sensitive data: API keys, passwords, tokens, file contents
 * - Timing support via logger.time() for performance tracking
 * - Production-safe: debug logs suppressed when NODE_ENV=production
 *
 * Usage:
 *   const log = createLogger("expenses");
 *   log.info("receipt uploaded", { orgId, fileName, fileSize });
 *   const done = log.time("ai-extraction");
 *   // ... work ...
 *   done("extraction complete", { model, strategy });
 */

import { currentTraceId } from "./trace";

type LogLevel = "debug" | "info" | "warn" | "error";

const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

const MIN_LEVEL: LogLevel =
  process.env.NODE_ENV === "production" ? "info" : "debug";

function shouldLog(level: LogLevel): boolean {
  return LOG_LEVELS[level] >= LOG_LEVELS[MIN_LEVEL];
}

/** Fields that must never appear in log output. */
const REDACTED_KEYS = new Set([
  "apiKey",
  "apikey",
  "api_key",
  "password",
  "secret",
  "token",
  "authorization",
  "cookie",
  "apiKeyEncrypted",
  "apiKeyIv",
  "secretAccessKey",
  "accessKeyId",
  "subscriptionKey",
  "aadeUserId",
  "configJson",
  "responseBody",
  "requestXml",
  "responseXml",
]);

function sanitize(data: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (REDACTED_KEYS.has(key) || REDACTED_KEYS.has(key.toLowerCase())) {
      clean[key] = "[REDACTED]";
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      clean[key] = sanitize(value as Record<string, unknown>);
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

/** `module.kebab-case-of-message`, for calls that pass no `event`. */
function defaultEvent(module: string, message: string): string {
  const slug = message
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${module}.${slug || "log"}`;
}

function emit(
  level: LogLevel,
  module: string,
  message: string,
  data?: Record<string, unknown>,
) {
  if (!shouldLog(level)) return;

  // Sanitize once and reuse for both the stdout JSON line and the Sentry
  // extras. If sanitize ever grows from "redact-by-keyname" into something
  // that mutates or normalises (e.g. trims long strings), the two surfaces
  // would otherwise diverge.
  const safe = data ? sanitize(data) : null;

  // `traceId` is never taken from caller data. Fixed fields go first in a
  // set order so every line starts the same way.
  const { event, orgId, errorCode, ...rest } = safe ?? {};
  delete rest.traceId;
  const extras = { ...(safe ?? {}) };
  delete extras.traceId;
  const entry = {
    ts: new Date().toISOString(),
    level,
    event: typeof event === "string" ? event : defaultEvent(module, message),
    msg: message,
    module,
    traceId: currentTraceId(),
    orgId,
    errorCode,
    ...rest,
  };

  const output = JSON.stringify(entry);

  switch (level) {
    case "error":
      console.error(output);
      // Pipe error-level logs to Sentry/GlitchTip with module-scoped
      // fingerprint so the same failure deduplicates into one issue.
      //
      // Convention: log messages are STATIC strings ("email send failed",
      // "redis connection lost"); dynamic data goes in `data`. The
      // fingerprint `[module, message]` only dedupes well when callers
      // honour this — interpolating IDs into the message
      // (e.g. `failed to fetch invoice ${id}`) splits the issue list per
      // ID and defeats the dedup. Code review for new log.error sites.
      //
      // Dynamic import keeps the logger usable in test/dev without the
      // SDK installed; .catch() swallows missing-module in those envs.
      void import("@sentry/nextjs")
        .then((Sentry) => {
          Sentry.withScope((scope) => {
            scope.setTag("module", module);
            scope.setExtras(extras);
            scope.setFingerprint([module, message]);
            Sentry.captureException(new Error(message));
          });
        })
        .catch(() => {
          // Sentry not present (dev/test/edge runtime without SDK) — no-op.
        });
      break;
    case "warn":
      console.warn(output);
      break;
    default:
      console.log(output);
  }
}

export interface Logger {
  debug(message: string, data?: Record<string, unknown>): void;
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
  /** Start a timer. Returns a function to call when done. */
  time(
    operation: string,
  ): (message?: string, data?: Record<string, unknown>) => void;
}

export function createLogger(module: string): Logger {
  return {
    debug: (msg, data) => emit("debug", module, msg, data),
    info: (msg, data) => emit("info", module, msg, data),
    warn: (msg, data) => emit("warn", module, msg, data),
    error: (msg, data) => emit("error", module, msg, data),
    time(operation: string) {
      const start = performance.now();
      return (message?: string, data?: Record<string, unknown>) => {
        const durationMs = Math.round(performance.now() - start);
        emit("info", module, message ?? `${operation} completed`, {
          operation,
          durationMs,
          ...data,
        });
      };
    },
  };
}
