import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createTestDb } from "@opentab/db/test-utils";
import { sentryInitOptions } from "@/lib/sentry/init-options";
import { createLogger } from "@/lib/logging";
import { sentryReady } from "@/lib/logging/sentry-ready";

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

    Sentry.init({ ...sentryInitOptions("worker"), transport });

    console.log(`before: ${CANARY_CRUMB} ${CANARY_EMAIL}`);

    const log = createLogger("billing");
    log.info(`sent to ${CANARY_EMAIL} vat ${CANARY_VAT}`, {
      event: "billing.sent",
      orgId: "3f2b8c1e-aaaa-bbbb-cccc-1234567890ab",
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

    // The logger imports the SDK dynamically: wait for that import, then flush.
    await sentryReady();
    expect(await Sentry.flush(2000)).toBe(true);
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
    expect(json).toContain("3f2b8c1e-aaaa-bbbb-cccc-1234567890ab");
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

  describe("an error report of a failed query", () => {
    // A value from a row, as a user typed it; the database refuses it as a date.
    const ROW_VALUE = "Zephyrine Quokka Holdings";
    const refuse = (db: { execute: (q: ReturnType<typeof sql>) => unknown }) =>
      Promise.resolve(db.execute(sql`select ${ROW_VALUE}::date`)).catch(
        (err: unknown) => err,
      );
    let fromCreateDb: string;
    let fromDriver: string;

    beforeAll(async () => {
      const { db, teardown } = await createTestDb();
      const before = collected.length;
      Sentry.captureException(await refuse(db));
      expect(await Sentry.flush(2000)).toBe(true);
      fromCreateDb = JSON.stringify(collected.slice(before));

      // The error Drizzle and the driver make, without `createDb`.
      const mid = collected.length;
      Sentry.captureException(await refuse(drizzle(db.$client)));
      expect(await Sentry.flush(2000)).toBe(true);
      fromDriver = JSON.stringify(collected.slice(mid));
      await teardown();
    });

    it("the driver's own error carries the value, so the check below can see a leak", () => {
      expect(fromDriver).toContain(ROW_VALUE);
    });

    it("the error of createDb carries the SQLSTATE and no value", () => {
      expect(fromCreateDb).toContain("22007");
      expect(fromCreateDb).not.toContain(ROW_VALUE);
    });
  });
});
