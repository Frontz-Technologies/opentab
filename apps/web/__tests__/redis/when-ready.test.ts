import { EventEmitter } from "node:events";
import type IORedis from "ioredis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { whenReady } from "@/lib/redis";

vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ warn: vi.fn(), info: vi.fn() }),
}));

function fakeRedis(status: string) {
  const emitter = new EventEmitter() as EventEmitter & { status: string };
  emitter.status = status;
  return emitter;
}

afterEach(() => vi.useRealTimers());

describe("whenReady", () => {
  it("shares one wait and one listener across concurrent callers, and cleans up", async () => {
    vi.useFakeTimers();
    const redis = fakeRedis("connecting");
    const waits = Array.from({ length: 50 }, () =>
      whenReady(redis as unknown as IORedis).then(
        () => "ok",
        (e: Error) => e.message,
      ),
    );
    // One permanent listener for the state flag, one for the shared wait.
    expect(redis.listenerCount("ready")).toBe(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await Promise.all(waits)).toEqual(Array(50).fill("redis not ready"));
    expect(redis.listenerCount("ready")).toBe(1);
  });

  it("resolves callers when the first connection arrives", async () => {
    const redis = fakeRedis("connecting");
    const wait = whenReady(redis as unknown as IORedis);
    redis.status = "ready";
    redis.emit("ready");
    await expect(wait).resolves.toBeUndefined();
  });

  it("refuses at once after the connection was ready and was lost", async () => {
    const redis = fakeRedis("connecting");
    const first = whenReady(redis as unknown as IORedis);
    redis.status = "ready";
    redis.emit("ready");
    await first;
    redis.status = "reconnecting";
    await expect(whenReady(redis as unknown as IORedis)).rejects.toThrow(
      "redis reconnecting",
    );
    expect(redis.listenerCount("ready")).toBe(1);
  });
});

describe("whenReady from a ready client", () => {
  it("refuses at once after a drop when the first call found it ready", async () => {
    vi.useFakeTimers();
    const redis = fakeRedis("ready");
    await whenReady(redis as unknown as IORedis);
    redis.status = "reconnecting";
    await expect(whenReady(redis as unknown as IORedis)).rejects.toThrow(
      "redis reconnecting",
    );
  });
});
