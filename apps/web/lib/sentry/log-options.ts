import type { Log, NodeOptions } from "@sentry/nextjs";
import { redactRemote, scrubText } from "@/lib/logging";

/**
 * Every `dataCollection` key, set explicitly: remote events carry only
 * allow-listed fields, so no key may fall back to an SDK default. `Required`
 * makes a key added by a later SDK version fail the type check until it is
 * set here.
 */
export const sentryDataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  // Source code around a frame, not user data: the SDK default.
  frameContextLines: 5,
} satisfies Required<NonNullable<NodeOptions["dataCollection"]>>;

/**
 * The attributes the SDK adds to every log itself (release, environment, SDK
 * name and version, parent span id). The SDK also adds `user.*` and replay
 * keys before `beforeSendLog` runs: they are not listed, so the allow-list
 * drops them. Any other `sentry.*` key, template and parameters included, is
 * caller data and goes through the allow-list.
 */
const SDK_LOG_ATTRIBUTES = new Set([
  "sentry.release",
  "sentry.environment",
  "sentry.sdk.name",
  "sentry.sdk.version",
  "sentry.trace.parent_span_id",
]);

/**
 * Last-line backstop for remote logs: they carry only allow-listed fields,
 * whatever the caller of `Sentry.logger` passed, plus the exact SDK keys
 * above. A throw drops the log.
 */
export const sentryLogOptions: {
  beforeSendLog: (log: Log) => Log | null;
  dataCollection: typeof sentryDataCollection;
} = {
  dataCollection: sentryDataCollection,
  beforeSendLog: (log) => {
    try {
      const attributes = log.attributes ?? {};
      const sdk: Record<string, unknown> = {};
      const others: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(attributes)) {
        if (!SDK_LOG_ATTRIBUTES.has(key)) others[key] = value;
        // A caller can set these keys too: keep plain short values only.
        else if (typeof value === "string" && scrubText(value) === value) {
          sdk[key] = value;
        }
      }
      const redacted = redactRemote(String(log.message), others);
      return {
        level: log.level,
        severityNumber: log.severityNumber,
        message: redacted.message,
        attributes: { ...sdk, ...redacted.attributes },
      };
    } catch {
      return null;
    }
  },
};
