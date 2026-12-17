import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { sentryInitOptions } from "@/lib/sentry/init-options";

// Real SDK, fake transport: an Issue raised while a request is handled
// carries the request path; the path must not reach the transport raw.
const TOKEN = ["tok_CNRY", "abcdef", "0123456789", "abcdef012345"].join("");
const SHARE = "CanaryShareToken123";
const PATHS = [`/api/invoices/${TOKEN}/pdf`, `/share/package/${SHARE}`];

const collected: unknown[] = [];
const transport = () => ({
  send: async (envelope: unknown) => {
    collected.push(envelope);
    return {};
  },
  flush: async () => true,
});

describe("an Issue for a request path carries no secret segment", () => {
  beforeAll(async () => {
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
    process.env.SENTRY_DSN = "https://public@example.invalid/1";
    Sentry.init({ ...sentryInitOptions("worker"), transport });

    for (const path of PATHS) {
      await Sentry.withIsolationScope(async (scope) => {
        scope.setSDKProcessingMetadata({
          normalizedRequest: {
            method: "GET",
            url: `https://app.example.com${path}`,
          },
        });
        scope.setTransactionName(`GET ${path}`);
        Sentry.addBreadcrumb({ category: "http", data: { url: path } });
        Sentry.captureException(new Error("pdf failed"));
        // Flush inside the scope, so each event is sent before the scope ends.
        expect(await Sentry.flush(2000)).toBe(true);
      });
    }
    await Sentry.flush(2000);
  });

  afterAll(async () => {
    await Sentry.close(2000);
    delete process.env.SENTRY_DSN;
    vi.restoreAllMocks();
  });

  it("sends the Issue", () => {
    expect(JSON.stringify(collected)).toContain("pdf failed");
  });

  it.each([TOKEN, "CNRYabcdef", SHARE])("carries no %s", (canary) => {
    expect(JSON.stringify(collected)).not.toContain(canary);
  });
});
