import type { Log, NodeOptions } from "@sentry/nextjs";
import { redactRemote } from "@/lib/logging";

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
 * Last-line backstop for remote logs: they carry only allow-listed fields,
 * whatever the caller of `Sentry.logger` passed. SDK `sentry.*` attributes
 * stay, except template parameters. A throw drops the log.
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
        if (key.startsWith("sentry.message.parameter")) continue;
        if (key.startsWith("sentry.")) sdk[key] = value;
        else others[key] = value;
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
