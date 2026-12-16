// Remote sinks for log lines: Sentry-compatible Logs (opt-in by
// LOG_FORWARD_LEVEL) and Issues (error level). The caller writes stdout
// first; a remote failure never reaches the caller. Every remote value goes
// through `redactRemote`, which keeps allow-listed fields only.

import { defaultEvent, redactRemote } from "./redact";
import { scrubText } from "./scrub-text";
import {
  parseForwardLevel,
  shouldForward,
  type ForwardLevel,
  type LogLevel,
} from "./forward-level";

export interface RemoteLogInput {
  level: LogLevel;
  module: string;
  message: string;
  traceId?: string;
  data?: Record<string, unknown>;
}

let warnedInvalidLevel = false;

/** Read on every call, so a test can change it; a container's env does not. */
function forwardLevel(): ForwardLevel {
  const parsed = parseForwardLevel(process.env.LOG_FORWARD_LEVEL);
  if (parsed !== null) return parsed;
  if (!warnedInvalidLevel) {
    warnedInvalidLevel = true;
    console.warn(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: "warn",
        event: "logging.forward-level-invalid",
        msg: "LOG_FORWARD_LEVEL is not off, info, warn or error; log forwarding is off",
        module: "logging",
      }),
    );
  }
  return "off";
}

function remoteRecord(input: RemoteLogInput) {
  const rest = { ...input.data };
  const { event, orgId, errorCode } = rest;
  for (const key of ["event", "orgId", "errorCode", "traceId", "droppedKeys"]) {
    delete rest[key];
  }
  return redactRemote(input.message, {
    ...rest,
    module: input.module,
    event:
      typeof event === "string"
        ? event
        : defaultEvent(input.module, scrubText(input.message)),
    traceId: input.traceId,
    orgId,
    errorCode,
  });
}

export function forwardLog(input: RemoteLogInput): void {
  try {
    if (!process.env.SENTRY_DSN) return;
    if (!shouldForward(input.level, forwardLevel())) return;
    const level = input.level;
    if (level === "debug") return;
    const { message, attributes } = remoteRecord(input);
    void import("@sentry/nextjs")
      .then((Sentry) => {
        Sentry.logger[level](message, attributes);
      })
      .catch(() => {});
  } catch {
    // Remote failure: nothing to do, stdout is already written.
  }
}

export function captureIssue(input: RemoteLogInput): void {
  try {
    const { message, attributes } = remoteRecord(input);
    void import("@sentry/nextjs")
      .then((Sentry) => {
        Sentry.withScope((scope) => {
          scope.setTag("module", input.module);
          scope.setExtras(attributes);
          scope.setFingerprint([input.module, message]);
          Sentry.captureException(new Error(message));
        });
      })
      .catch(() => {});
  } catch {
    // Remote failure: nothing to do, stdout is already written.
  }
}
