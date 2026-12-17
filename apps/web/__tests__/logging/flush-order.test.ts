import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";

const envelopes: unknown[] = [];

describe("log then flush, no wait in between", () => {
  beforeEach(() => {
    vi.resetModules();
    envelopes.length = 0;
    process.env.SENTRY_DSN = "https://public@example.invalid/1";
    process.env.LOG_FORWARD_LEVEL = "info";
    vi.spyOn(console, "error").mockImplementation(() => {});
    Sentry.init({
      dsn: process.env.SENTRY_DSN,
      transport: () => ({
        send: async (envelope: unknown) => {
          envelopes.push(envelope);
          return {};
        },
        flush: async () => true,
      }),
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    delete process.env.SENTRY_DSN;
    delete process.env.LOG_FORWARD_LEVEL;
    await Sentry.close();
  });

  it("sends the log line and the issue logged just before flushRemote", async () => {
    const { createLogger } = await import("@/lib/logging/logger");
    const { flushRemote } = await import("@/lib/logging/flush");
    createLogger("worker").error("worker fatal");
    await flushRemote();
    const text = JSON.stringify(envelopes);
    expect(text).toContain('"type":"log"');
    expect(text).toContain("worker fatal");
    expect(text).toContain('"type":"event"');
  });
});
