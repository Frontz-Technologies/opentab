import type { Log, NodeOptions } from "@sentry/nextjs";
import { redactRemote, scrubText } from "@/lib/logging";

/**
 * Every `dataCollection` key, set explicitly, so none falls back to an SDK
 * default. `Required` makes a new SDK key fail the type check until set here.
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
 * The attributes the SDK adds to every log itself. Other keys, `user.*` and
 * replay keys included, go through the allow-list and are dropped.
 */
const SDK_LOG_ATTRIBUTES = new Set([
  "sentry.release",
  "sentry.environment",
  "sentry.sdk.name",
  "sentry.sdk.version",
  "sentry.trace.parent_span_id",
]);

/** Last-line backstop: remote logs keep allow-listed fields and the SDK keys. */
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
