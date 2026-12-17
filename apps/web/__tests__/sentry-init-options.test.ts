import { describe, it, expect, afterEach } from "vitest";
import { sentryInitOptions } from "@/lib/sentry/init-options";
import {
  sentryLogOptions,
  sentryDataCollection,
} from "@/lib/sentry/log-options";
import { hostOnlyBreadcrumb } from "@/lib/sentry/trace-options";
import { beforeSend } from "@/lib/sentry/before-send";

const RUNTIMES = ["nodejs", "edge", "worker"] as const;

describe.each(RUNTIMES)("sentryInitOptions(%s)", (runtime) => {
  it("wires the shared hooks and data collection", () => {
    const options = sentryInitOptions(runtime);

    expect(typeof options.beforeSend).toBe("function");
    expect(options.beforeSend).toBe(beforeSend);
    expect(options.beforeSendLog).toBe(sentryLogOptions.beforeSendLog);
    expect(options.dataCollection).toEqual(sentryDataCollection);
    expect(options.dataCollection).toBe(sentryDataCollection);
    expect(options.tracePropagationTargets).toEqual([]);
    expect(options.beforeBreadcrumb).toBe(hostOnlyBreadcrumb);
    expect(options.tracesSampleRate).toBe(0);
  });

  it("disables OpenTelemetry setup for non-edge runtimes", () => {
    const options = sentryInitOptions(runtime);

    if (runtime === "edge") {
      expect(options.enableOpenTelemetrySetup).toBeUndefined();
    } else {
      expect(options.enableOpenTelemetrySetup).toBe(false);
    }
  });
});

describe("sentryInitOptions", () => {
  const originalDsn = process.env.SENTRY_DSN;

  afterEach(() => {
    if (originalDsn === undefined) {
      delete process.env.SENTRY_DSN;
    } else {
      process.env.SENTRY_DSN = originalDsn;
    }
  });

  it("takes no overrides, so a caller cannot replace a hook", () => {
    expect(sentryInitOptions.length).toBe(1);
  });

  it("reads dsn from process.env.SENTRY_DSN", () => {
    process.env.SENTRY_DSN = "https://public@example.invalid/1";

    expect(sentryInitOptions("nodejs").dsn).toBe(
      "https://public@example.invalid/1",
    );
  });
});
