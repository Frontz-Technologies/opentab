import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { closeDemoAccount, checkDemoAddress } = vi.hoisted(() => ({
  closeDemoAccount: vi.fn(),
  checkDemoAddress: vi.fn(),
}));

vi.mock("@/lib/demo", () => ({ closeDemoAccount, checkDemoAddress }));
vi.mock("@/lib/auth-server", () => ({
  auth: { $context: Promise.resolve({ marker: "context" }) },
}));

const KEYS = ["NEXT_RUNTIME", "ENCRYPTION_KEY", "SENTRY_DSN"];

describe("start of the server (instrumentation register)", () => {
  const saved: Record<string, string | undefined> = {};
  const error = vi.fn();
  const warn = vi.fn();

  beforeEach(() => {
    for (const k of KEYS) saved[k] = process.env[k];
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.ENCRYPTION_KEY = "a".repeat(64);
    delete process.env.SENTRY_DSN;
    closeDemoAccount.mockReset().mockResolvedValue(undefined);
    checkDemoAddress.mockReset().mockResolvedValue("free");
    error.mockReset();
    warn.mockReset();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(error);
    vi.spyOn(console, "warn").mockImplementation(warn);
  });

  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const start = async () => (await import("@/instrumentation")).register();

  it("with the demo off ends the demo account's sessions and tokens", async () => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "false");
    await start();
    expect(closeDemoAccount).toHaveBeenCalledTimes(1);
    expect(closeDemoAccount).toHaveBeenCalledWith({ marker: "context" });
  });

  it("with the demo on leaves its sessions alone", async () => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    await start();
    expect(closeDemoAccount).not.toHaveBeenCalled();
    expect(checkDemoAddress).toHaveBeenCalledTimes(1);
  });

  it("starts even when the clean-up fails, and says so", async () => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "false");
    closeDemoAccount.mockRejectedValue(new Error("db down"));
    await expect(start()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("warns when a real account holds the demo address", async () => {
    vi.stubEnv("DEMO_SAMPLE_DATA_ENABLED", "true");
    checkDemoAddress.mockResolvedValue("taken");
    await start();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain("real account");
  });
});
