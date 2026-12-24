import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { errorLog } = vi.hoisted(() => ({ errorLog: vi.fn() }));

vi.mock("@/lib/logging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logging")>()),
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: errorLog,
    debug: vi.fn(),
    time: () => () => {},
  }),
}));

const KEYS = ["NEXT_RUNTIME", "ENCRYPTION_KEY", "SENTRY_DSN", "AI_BASE_URL"];

describe("start-up check of AI_BASE_URL", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of KEYS) saved[k] = process.env[k];
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.ENCRYPTION_KEY = "a".repeat(64);
    delete process.env.SENTRY_DSN;
    delete process.env.AI_BASE_URL;
    errorLog.mockClear();
    vi.resetModules();
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    vi.restoreAllMocks();
  });

  it("logs the right address at boot when a maker's host has another path", async () => {
    process.env.AI_BASE_URL = "https://api.anthropic.com";
    const { register } = await import("@/instrumentation");

    await register();

    expect(errorLog).toHaveBeenCalledWith(
      "AI_BASE_URL has the wrong path for this provider",
      { expected: "https://api.anthropic.com/v1" },
    );
  });

  it("logs nothing for a correct or compatible address", async () => {
    const { register } = await import("@/instrumentation");

    for (const url of [
      "https://api.anthropic.com/v1",
      "https://llm.example.com/v1",
    ]) {
      process.env.AI_BASE_URL = url;
      await register();
    }

    expect(errorLog).not.toHaveBeenCalled();
  });
});
