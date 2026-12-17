import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";

const sentry = vi.hoisted(() => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  captureException: vi.fn(),
  setTag: vi.fn(),
  setExtras: vi.fn(),
  setFingerprint: vi.fn(),
}));
vi.mock("@sentry/nextjs", () => ({
  logger: sentry.logger,
  captureException: sentry.captureException,
  withScope: (cb: (s: object) => void) =>
    cb({
      setTag: sentry.setTag,
      setExtras: sentry.setExtras,
      setFingerprint: sentry.setFingerprint,
    }),
}));

// Fresh module each time, so the warn-once flag resets.
async function load() {
  vi.resetModules();
  return (await import("@/lib/logging/logger")).createLogger("billing");
}

// Waits for the logger's queued sink calls: they run through the shared Sentry
// import promise, so once it and one more turn have passed they have landed.
// Call it after `load()`, which resets modules, so it sees the fresh promise.
async function settle() {
  await (await import("@/lib/logging/sentry-ready")).sentryReady();
  await new Promise((r) => setImmediate(r));
}

// For tests that assert nothing was sent: also waits a fixed 30 ms, since a
// send delayed by a timer would not go through the import promise.
async function settleQuiet() {
  await settle();
  // eslint-disable-next-line no-restricted-syntax -- proves nothing was sent: there is no event to await
  await new Promise((r) => setTimeout(r, 30));
}

describe("remote log sinks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const fn of Object.values(sentry.logger)) fn.mockReset();
    process.env.SENTRY_DSN = "https://public@example.invalid/1";
    delete process.env.LOG_FORWARD_LEVEL;
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.SENTRY_DSN;
    delete process.env.LOG_FORWARD_LEVEL;
  });

  it("sends no log items by default, but Issues still arrive", async () => {
    const log = await load();
    log.info("a");
    log.warn("b");
    log.error("c");
    await settleQuiet();

    expect(sentry.logger.info).not.toHaveBeenCalled();
    expect(sentry.logger.warn).not.toHaveBeenCalled();
    expect(sentry.logger.error).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledTimes(1);
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
    expect(sentry.setExtras.mock.calls[0][0]).toMatchObject({
      module: "billing",
    });
  });

  it("info forwards info, warn and error with the fixed fields", async () => {
    process.env.LOG_FORWARD_LEVEL = "info";
    const log = await load();
    log.info("sent invoice", {
      orgId: "3f2b8c1e-aaaa-bbbb-cccc-1234567890ab",
      errorCode: "x.y",
      invoiceId: "7a1d9e22-aaaa-bbbb-cccc-0987654321fe",
      event: "billing.sent",
    });
    log.warn("w");
    log.error("e");
    log.debug("d");
    await settle();

    expect(sentry.logger.info).toHaveBeenCalledTimes(1);
    expect(sentry.logger.info.mock.calls[0][0]).toBe("sent invoice");
    expect(sentry.logger.info.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        module: "billing",
        event: "billing.sent",
        orgId: "3f2b8c1e-aaaa-bbbb-cccc-1234567890ab",
        errorCode: "x.y",
        invoiceId: "7a1d9e22-aaaa-bbbb-cccc-0987654321fe",
      }),
    );
    expect(sentry.logger.warn).toHaveBeenCalledTimes(1);
    expect(sentry.logger.error).toHaveBeenCalledTimes(1);
  });

  it("warn skips info", async () => {
    process.env.LOG_FORWARD_LEVEL = "warn";
    const log = await load();
    log.info("i");
    log.warn("w");
    await settleQuiet();

    expect(sentry.logger.info).not.toHaveBeenCalled();
    expect(sentry.logger.warn).toHaveBeenCalledTimes(1);
  });

  it("treats an unknown value as off and warns once, without echoing it", async () => {
    process.env.LOG_FORWARD_LEVEL = "verbose";
    const log = await load();
    log.info("a");
    log.info("b");
    await settleQuiet();

    expect(sentry.logger.info).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledTimes(1);
    const raw = String((console.warn as unknown as Mock).mock.calls[0][0]);
    expect(JSON.parse(raw)).toMatchObject({
      event: "logging.forward-level-invalid",
    });
    expect(raw).not.toContain("verbose");
  });

  it("treats an empty value as off without a warning", async () => {
    process.env.LOG_FORWARD_LEVEL = "";
    const log = await load();
    log.info("a");
    await settleQuiet();

    expect(sentry.logger.info).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("sends no logs without a DSN", async () => {
    delete process.env.SENTRY_DSN;
    process.env.LOG_FORWARD_LEVEL = "info";
    const log = await load();
    log.info("a");
    await settleQuiet();

    expect(sentry.logger.info).not.toHaveBeenCalled();
  });

  it("drops fields that are not allow-listed and keeps stdout unchanged", async () => {
    process.env.LOG_FORWARD_LEVEL = "info";
    const log = await load();
    log.info("x", {
      userEmail: "jane@example.com",
      fileName: "invoice.pdf",
      count: 4,
    });
    await settle();

    const forwarded = sentry.logger.info.mock.calls[0][1];
    expect(forwarded.count).toBe(4);
    expect(forwarded.droppedKeys).toBe("userEmail,fileName");
    const all = JSON.stringify(sentry.logger.info.mock.calls);
    expect(all).not.toContain("jane@example.com");
    expect(all).not.toContain("invoice.pdf");
    const line = String((console.log as unknown as Mock).mock.calls[0][0]);
    expect(line).toContain("jane@example.com");
  });

  it("scrubs the message and derives the event from the scrubbed text", async () => {
    process.env.LOG_FORWARD_LEVEL = "info";
    const log = await load();
    log.info("mail to jane@example.com failed");
    await settle();

    expect(sentry.logger.info.mock.calls[0][0]).toBe("mail to [email] failed");
    expect(sentry.logger.info.mock.calls[0][1].event).toBe(
      "billing.mail-to-email-failed",
    );
  });

  it("never takes the trace id from caller data", async () => {
    process.env.LOG_FORWARD_LEVEL = "info";
    const log = await load();
    log.info("x", { traceId: "f".repeat(32) });
    await settle();

    expect(sentry.logger.info.mock.calls[0][1]).not.toHaveProperty("traceId");
  });

  it("keeps a throwing sink away from the caller", async () => {
    process.env.LOG_FORWARD_LEVEL = "info";
    sentry.logger.info.mockImplementation(() => {
      throw new Error("boom");
    });
    const log = await load();

    expect(() => log.info("x")).not.toThrow();
    await settle();
    expect(console.log).toHaveBeenCalledTimes(1);
  });

  it("reads the level on every call", async () => {
    process.env.LOG_FORWARD_LEVEL = "off";
    const log = await load();
    log.info("a");
    await settleQuiet();
    expect(sentry.logger.info).not.toHaveBeenCalled();

    process.env.LOG_FORWARD_LEVEL = "info";
    log.info("b");
    await vi.waitFor(() => {
      expect(sentry.logger.info).toHaveBeenCalledTimes(1);
    });
  });

  it("ignores a droppedKeys value from the caller", async () => {
    process.env.LOG_FORWARD_LEVEL = "info";
    const log = await load();
    log.info("a", { droppedKeys: "Maria,Papadopoulou", count: 1 });
    await settle();

    expect(sentry.logger.info).toHaveBeenCalledTimes(1);
    const attributes = sentry.logger.info.mock.calls[0][1];
    expect(attributes.droppedKeys).toBeUndefined();
    expect(JSON.stringify(attributes)).not.toContain("Maria");
  });
});
