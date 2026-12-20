import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import IORedis from "ioredis";

vi.mock("@/lib/logging", () => ({
  createLogger: () => ({
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

const sockets: IORedis[] = [];

function deadRedis() {
  const r = new IORedis("redis://127.0.0.1:1", {
    enableOfflineQueue: false,
    lazyConnect: true,
    retryStrategy: () => null,
  });
  r.on("error", () => {});
  sockets.push(r);
  return r;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  while (sockets.length) sockets.pop()!.disconnect();
});

describe("rate limit with the store down", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("refuses instead of throwing when Redis is unreachable", async () => {
    const { createRateLimit, UNAVAILABLE_RETRY_SEC } =
      await import("@/lib/rate-limit");
    const limit = createRateLimit({
      name: "t",
      points: 5,
      windowSec: 60,
      redis: deadRedis(),
    });
    expect(await limit.consume("k")).toEqual({
      ok: false,
      unavailable: true,
      retryAfterSec: UNAVAILABLE_RETRY_SEC,
    });
  });

  it("refuses when no Redis URL is configured", async () => {
    vi.stubEnv("REDIS_URL", "");
    const { createRateLimit } = await import("@/lib/rate-limit");
    const limit = createRateLimit({ name: "t", points: 5, windowSec: 60 });
    expect(await limit.consume("k")).toMatchObject({
      ok: false,
      unavailable: true,
    });
  });

  it("answers the auth storage with not allowed instead of throwing", async () => {
    const { createAuthRateLimitStorage, UNAVAILABLE_RETRY_SEC } =
      await import("@/lib/rate-limit");
    const storage = createAuthRateLimitStorage({
      secret: "test-secret",
      redis: deadRedis(),
    });
    expect(
      await storage.consume("ip|/sign-in/email", { window: 10, max: 3 }),
    ).toEqual({ allowed: false, retryAfter: UNAVAILABLE_RETRY_SEC });
  });
});
