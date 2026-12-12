import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { initMock, registerOTelMock } = vi.hoisted(() => ({
  initMock: vi.fn(),
  registerOTelMock: vi.fn(),
}));

vi.mock("@sentry/nextjs", () => ({ init: initMock }));
vi.mock("@vercel/otel", () => ({ registerOTel: registerOTelMock }));
vi.mock("@/lib/net-safety", () => ({ checkOutboundConfigOrExit: vi.fn() }));

import { register } from "@/instrumentation";

const ENV = ["NEXT_RUNTIME", "ENCRYPTION_KEY", "SENTRY_DSN"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  process.env.NEXT_RUNTIME = "nodejs";
  process.env.ENCRYPTION_KEY = "a".repeat(64);
  process.env.SENTRY_DSN = "https://public@sentry.invalid/1";
  initMock.mockClear();
  registerOTelMock.mockClear();
});

afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("register() trace setup", () => {
  it("registers OpenTelemetry with no span processors (nothing is exported)", async () => {
    await register();
    expect(registerOTelMock).toHaveBeenCalledWith(
      expect.objectContaining({ spanProcessors: [] }),
    );
  });

  it("keeps Sentry from replacing the provider and from reading the client's traceparent", async () => {
    await register();
    const opts = initMock.mock.calls[0][0];
    expect(opts.enableOpenTelemetrySetup).toBe(false);

    const defaults = ["Http", "Http.Server", "Console", "Dedupe"].map(
      (name) => ({ name }),
    );
    expect(
      opts.integrations(defaults).map((i: { name: string }) => i.name),
    ).toEqual(["Console", "Dedupe"]);
  });

  it("drops breadcrumbs, which would share one scope across requests", async () => {
    await register();
    expect(
      initMock.mock.calls[0][0].beforeBreadcrumb({ message: "x" }),
    ).toBeNull();
  });

  it("registers OpenTelemetry even when the DSN is unset", async () => {
    delete process.env.SENTRY_DSN;
    await register();
    expect(registerOTelMock).toHaveBeenCalledTimes(1);
    expect(initMock).not.toHaveBeenCalled();
  });
});
