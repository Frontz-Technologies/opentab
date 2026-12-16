import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { beforeSend } from "@/lib/sentry/before-send";
import { sentryTraceOptions } from "@/lib/sentry/trace-options";
import { sentryLogOptions } from "@/lib/sentry/log-options";
import { createLogger } from "@/lib/logging";

// Real SDK, fake transport, one request scope: what the transport receives is
// what would leave the process.
const EMAIL = "request.canary@leak-test.example";
const IP = "203.0.113.77";
const FILE = "Receipt-Maria.webp";
const UNICODE_EMAIL = "jörg@müller.de";
const QUOTED = "'/uploads/John Smith tax return.pdf'";
const PARAMS = "params: ParamsCanary9911,jane";

const collected: unknown[] = [];
const transport = () => ({
  send: async (envelope: unknown) => {
    collected.push(envelope);
    return {};
  },
  flush: async () => true,
});

describe("remote events carry only allow-listed fields", () => {
  beforeAll(async () => {
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
    process.env.SENTRY_DSN = "https://public@example.invalid/1";
    process.env.LOG_FORWARD_LEVEL = "info";
    Sentry.init({
      dsn: "https://public@example.invalid/1",
      environment: "test",
      tracesSampleRate: 0,
      ...sentryTraceOptions,
      ...sentryLogOptions,
      beforeSend: (event, hint) => beforeSend(event, hint),
      transport,
    });

    const log = createLogger("billing");
    await Sentry.withIsolationScope(async (scope) => {
      scope.setSDKProcessingMetadata({
        normalizedRequest: {
          method: "GET",
          url: `https://app.example.com/invoices?email=${EMAIL}`,
          query_string: `email=${EMAIL}`,
          headers: {
            "x-forwarded-for": IP,
            "x-user-email": EMAIL,
            cookie: `session=${EMAIL}`,
          },
        },
        ipAddress: IP,
      });
      log.error("export failed", { errorCode: "export.failed", userName: "x" });
      Sentry.captureException(
        new Error(
          `read ${FILE} for ${UNICODE_EMAIL} at ${QUOTED}\nFailed query: x\n${PARAMS}`,
        ),
      );
      log.info(`read ${FILE} for ${UNICODE_EMAIL} at ${QUOTED}`, {
        userEmail: EMAIL,
        errorMessage: `Failed query: select 1\n${PARAMS}`,
      });
      await new Promise((r) => setTimeout(r, 200));
    });
    await Sentry.flush(2000);
  });

  afterAll(async () => {
    await Sentry.close(2000);
    delete process.env.SENTRY_DSN;
    delete process.env.LOG_FORWARD_LEVEL;
    vi.restoreAllMocks();
  });

  it("sends the issue and the log line", () => {
    const json = JSON.stringify(collected);
    expect(json).toContain("export failed");
    expect(json).toContain("read [file] for [email] at [file]");
  });

  it.each([
    EMAIL,
    IP,
    "ip_address",
    "x-forwarded-for",
    "session=",
    FILE,
    UNICODE_EMAIL,
    "John Smith",
    "ParamsCanary9911",
  ])("carries no %s", (canary) => {
    expect(JSON.stringify(collected)).not.toContain(canary);
  });

  it("names the dropped fields in the log item, once", () => {
    const json = JSON.stringify(collected);
    expect(json).toContain('"droppedKeys"');
    expect(json).toMatch(/"droppedKeys":\{"value":"userEmail/);
  });
});
