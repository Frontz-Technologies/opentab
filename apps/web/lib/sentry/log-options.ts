import type { Log } from "@sentry/nextjs";
import { redactRemote } from "@/lib/logging";

/**
 * Last-line backstop for remote logs: they carry only allow-listed fields,
 * whatever the caller of `Sentry.logger` passed. SDK `sentry.*` attributes
 * stay, except template parameters. A throw drops the log.
 */
export const sentryLogOptions: { beforeSendLog: (log: Log) => Log | null } = {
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
