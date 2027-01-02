import type IORedis from "ioredis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }),
}));

vi.mock("ioredis", async () => {
  const { EventEmitter } = await import("node:events");
  class FakeRedis extends EventEmitter {
    status = "connecting";
  }
  function IORedis(this: unknown, _url: string, opts: unknown) {
    (IORedis as unknown as { lastOpts: unknown }).lastOpts = opts;
    return new FakeRedis();
  }
  return { default: IORedis };
});

type Fake = IORedis & { status: string };

beforeEach(() => {
  vi.resetModules();
  process.env.REDIS_URL = "redis://localhost:6379";
});

afterEach(() => {
  vi.useRealTimers();
});

describe("getFailFastRedis / whenReady", () => {
  it("refuses a client that dropped at once, without piling up listeners", async () => {
    const { getFailFastRedis, whenReady } = await import("@/lib/redis");
    const redis = getFailFastRedis() as Fake;
    const baseline = redis.listenerCount("ready");

    redis.status = "ready";
    redis.emit("ready");
    await expect(whenReady(redis)).resolves.toBeUndefined();

    redis.status = "reconnecting";
    vi.useFakeTimers();
    await expect(whenReady(redis)).rejects.toThrow("redis reconnecting");
    expect(redis.listenerCount("ready")).toBeLessThanOrEqual(baseline);
  });

  it("tracks everReady from creation, before any whenReady call", async () => {
    const { getFailFastRedis, whenReady } = await import("@/lib/redis");
    const redis = getFailFastRedis() as Fake;

    redis.status = "ready";
    redis.emit("ready");
    redis.status = "reconnecting";

    vi.useFakeTimers();
    await expect(whenReady(redis)).rejects.toThrow("redis reconnecting");
  });

  it("shares one instance and disables the offline queue", async () => {
    const { getFailFastRedis } = await import("@/lib/redis");
    const { default: Ctor } = await import("ioredis");

    const first = getFailFastRedis();
    expect(getFailFastRedis()).toBe(first);
    const opts = (
      Ctor as unknown as { lastOpts: { enableOfflineQueue: boolean } }
    ).lastOpts;
    expect(opts.enableOfflineQueue).toBe(false);
  });

  it("rejects a never-ready client after the bounded wait", async () => {
    const { getFailFastRedis, whenReady } = await import("@/lib/redis");
    const redis = getFailFastRedis();

    vi.useFakeTimers();
    const failure = whenReady(redis).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await failure).toHaveProperty(
      "message",
      expect.stringContaining("redis not ready"),
    );
  });
});
