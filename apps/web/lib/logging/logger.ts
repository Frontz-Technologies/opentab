/**
 * Structured JSON logger for server-side operations; never logs secrets.
 * createLogger("module") scopes context; debug is suppressed in production.
 */

import { currentTraceId } from "./trace";
import { defaultEvent, redactLocal } from "./redact";
import { captureIssue, forwardLog } from "./remote-sinks";
import { errorFields } from "./error-fields";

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

function emit(
  level: LogLevel,
  module: string,
  message: string,
  input?: Record<string, unknown>,
) {
  if (!shouldLog(level)) return;

  // A caught error, under `err` or any key, becomes its name, SQLSTATE and
  // constraint, or its message when it is not from the database.
  let data = input;
  if (input) {
    data = {};
    for (const [key, value] of Object.entries(input)) {
      if (key === "err" || value instanceof Error) {
        Object.assign(data, errorFields(value));
      } else {
        data[key] = value;
      }
    }
  }

  // Stdout keeps the key deny-list. Remote sinks do not use `safe`: they
  // build their own fields from `data` through the allow-list.
  const safe = data ? redactLocal(data) : null;

  // Fixed fields come from the logger, never from caller data. They go first
  // in a set order so every line starts the same way.
  const { event, orgId, errorCode, ...rest } = safe ?? {};
  for (const key of ["ts", "level", "msg", "module", "traceId"]) {
    delete rest[key];
  }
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
      // Log messages must be static strings; dynamic data goes in `data`.
      // Issues fingerprint by [module, message], so an ID in the message splits
      // the list.
      break;
    case "warn":
      console.warn(output);
      break;
    default:
      console.log(output);
  }

  // After stdout. Remote sinks never throw and never block the caller.
  const remote = { level, module, message, traceId: entry.traceId, data };
  forwardLog(remote);
  if (level === "error") captureIssue(remote);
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
