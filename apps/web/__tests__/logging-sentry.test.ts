import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  beforeEach,
  afterEach,
} from "vitest";

const { captureException, setTag, setExtras, setFingerprint } = vi.hoisted(
  () => ({
    captureException: vi.fn(),
    setTag: vi.fn(),
    setExtras: vi.fn(),
    setFingerprint: vi.fn(),
  }),
);

vi.mock("@sentry/nextjs", () => ({
  captureException,
  withScope: (
    cb: (scope: {
      setTag: typeof setTag;
      setExtras: typeof setExtras;
      setFingerprint: typeof setFingerprint;
    }) => void,
  ) => cb({ setTag, setExtras, setFingerprint }),
}));

import { createLogger } from "@/lib/logging/logger";
import { sentryReady } from "@/lib/logging/sentry-ready";

describe("logger error level → Sentry", () => {
  // Warm the dynamic `import("@sentry/nextjs")` cache once. On cold CI
  // workers the first resolution can take more than a single setTimeout(0)
  // microtask tick, which would let captureException calls leak into the
  // following test. After this beforeAll the import is cached and resolves
  // in one microtask cycle.
  beforeAll(async () => {
    const warmup = createLogger("warmup");
    warmup.error("warmup");
    await vi.waitFor(() => {
      expect(captureException).toHaveBeenCalled();
    });
    captureException.mockClear();
    setTag.mockClear();
    setExtras.mockClear();
    setFingerprint.mockClear();
  });

  beforeEach(() => {
    captureException.mockClear();
    setTag.mockClear();
    setExtras.mockClear();
    setFingerprint.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("captures error-level logs with module tag", async () => {
    const log = createLogger("email-transport");
    log.error("email send failed", { to: "user@example.com" });

    await vi.waitFor(() => {
      expect(captureException).toHaveBeenCalledOnce();
    });
    expect(setTag).toHaveBeenCalledWith("module", "email-transport");
  });

  it("fingerprints by [module, message] for dedup", async () => {
    const log = createLogger("worker");
    log.error("redis connection lost", { attempt: 3 });

    await vi.waitFor(() => {
      expect(setFingerprint).toHaveBeenCalledWith([
        "worker",
        "redis connection lost",
      ]);
    });
  });

  it("attaches only allow-listed fields as extras", async () => {
    const log = createLogger("auth");
    log.error("failed", {
      to: "u@x",
      password: "hunter2",
      apiKey: "sk-secret",
      orgId: "3f2b8c1e-aaaa-bbbb-cccc-1234567890ab",
      errorCode: "auth.failed",
      attempt: 3,
    });

    await vi.waitFor(() => {
      expect(setExtras).toHaveBeenCalled();
    });
    const extras = setExtras.mock.calls[0][0];
    expect(extras).toMatchObject({
      module: "auth",
      orgId: "3f2b8c1e-aaaa-bbbb-cccc-1234567890ab",
      errorCode: "auth.failed",
      attempt: 3,
      droppedKeys: "to,password,apiKey",
    });
    expect(JSON.stringify(extras)).not.toMatch(/hunter2|sk-secret|u@x/);
  });

  it("builds the Error and the fingerprint from the scrubbed message", async () => {
    const log = createLogger("mail");
    log.error("send failed for jane@example.com");

    await vi.waitFor(() => {
      expect(captureException).toHaveBeenCalled();
    });
    const captured = captureException.mock.calls[0][0] as Error;
    expect(captured.message).toBe("send failed for [email]");
    expect(setFingerprint).toHaveBeenCalledWith([
      "mail",
      "send failed for [email]",
    ]);
  });

  it("constructs an Error with the log message for the stack", async () => {
    const log = createLogger("invoicing");
    log.error("PDF render timed out");

    await vi.waitFor(() => {
      expect(captureException).toHaveBeenCalled();
    });
    const captured = captureException.mock.calls[0][0];
    expect(captured).toBeInstanceOf(Error);
    expect((captured as Error).message).toBe("PDF render timed out");
  });

  it("does not capture non-error levels", async () => {
    const log = createLogger("test");
    log.info("nothing to see");
    log.warn("watch out");
    log.debug("verbose");

    // Wait for the logger's queued work (the shared Sentry import promise),
    // then a fixed time.
    await sentryReady();
    // eslint-disable-next-line no-restricted-syntax -- proves nothing was captured: there is no event to await
    await new Promise((r) => setTimeout(r, 100));
    expect(captureException).not.toHaveBeenCalled();
  });
});
