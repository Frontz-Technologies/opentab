import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { beforeSend } from "@/lib/sentry/before-send";
import { sentryTraceOptions } from "@/lib/sentry/trace-options";
import { sentryLogOptions } from "@/lib/sentry/log-options";
import { createLogger } from "@/lib/logging";

// Real SDK, fake transport: whatever the transport receives (logs, events,
// breadcrumbs, contexts) is what would leave the process.
const CANARY_EMAIL = "canary.user@leak-test.example";
const CANARY_NAME = "CanaryDisplayName";
const CANARY_FILE = "CanaryReceipt-7781.pdf";
const CANARY_STACK = "CanaryStackFrame at /srv/app/secret.ts:1";
const CANARY_CRUMB = "CanaryConsoleBreadcrumb";
const CANARY_ERR = "CanaryErrorText-4455667";
const CANARY_VAT = "987654321";
const CANARY_IBAN = "GR1601101250000000012300695";
const CANARY_SHARE = "/share/package/CanaryShareToken123";

const collected: unknown[] = [];
const transport = () => ({
  send: async (envelope: unknown) => {
    collected.push(envelope);
    return {};
  },
  flush: async () => true,
});

describe("remote logging canary leak test", () => {
  beforeAll(async () => {
    // Quiet output; installed before init so the SDK wraps the spied console.
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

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

    console.log(`before: ${CANARY_CRUMB} ${CANARY_EMAIL}`);

    const log = createLogger("billing");
    log.info(`sent to ${CANARY_EMAIL} vat ${CANARY_VAT}`, {
      event: "billing.sent",
      orgId: "org-12345678",
      userEmail: CANARY_EMAIL,
      displayName: CANARY_NAME,
      fileName: CANARY_FILE,
      stack: CANARY_STACK,
      nested: { arr: [CANARY_IBAN, CANARY_SHARE] },
      count: 3,
    });
    log.warn(`warn ${CANARY_IBAN}`, {
      errorMessage: `failed for ${CANARY_EMAIL} at ${CANARY_SHARE}`,
    });
    console.log(`second ${CANARY_CRUMB}`);
    log.error(`export failed ${CANARY_FILE}`, {
      errorCode: "export.failed",
      userEmail: CANARY_EMAIL,
      displayName: CANARY_NAME,
      stack: CANARY_STACK,
      error: `bad ${CANARY_ERR} ${CANARY_EMAIL}`,
    });
    Sentry.captureException(
      new Error(`thrown ${CANARY_ERR} ${CANARY_EMAIL} ${CANARY_IBAN}`),
    );

    // The logger imports the SDK dynamically: give it a tick, then flush.
    await new Promise((r) => setTimeout(r, 200));
    await Sentry.flush(2000);
  });

  afterAll(async () => {
    await Sentry.close(2000);
    delete process.env.SENTRY_DSN;
    delete process.env.LOG_FORWARD_LEVEL;
    vi.restoreAllMocks();
  });

  it("sends log lines and issues", () => {
    const json = JSON.stringify(collected);
    expect(json).toContain("sent to [email]");
    expect(json).toContain("export failed [file]");
  });

  it("keeps the allowed fields", () => {
    const json = JSON.stringify(collected);
    expect(json).toContain("org-12345678");
    expect(json).toContain("billing.sent");
  });

  it.each([
    CANARY_EMAIL,
    CANARY_NAME,
    CANARY_FILE,
    CANARY_STACK,
    CANARY_CRUMB,
    CANARY_ERR,
    CANARY_VAT,
    CANARY_IBAN,
    CANARY_SHARE,
  ])("carries no canary: %s", (canary) => {
    expect(JSON.stringify(collected)).not.toContain(canary);
  });
});
