import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { flush } = vi.hoisted(() => ({ flush: vi.fn() }));

vi.mock("@sentry/nextjs", () => ({
  __esModule: true,
  flush,
}));

import { flushRemote } from "@/lib/logging/flush";

describe("flushRemote", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    flush.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns true when Sentry.flush resolves true, called with default 2000", async () => {
    flush.mockResolvedValue(true);

    const result = await flushRemote();

    expect(result).toBe(true);
    expect(flush).toHaveBeenCalledWith(2000);
  });

  it("returns false when Sentry.flush resolves false", async () => {
    flush.mockResolvedValue(false);

    await expect(flushRemote()).resolves.toBe(false);
  });

  it("returns false when the timeout timer wins", async () => {
    flush.mockReturnValue(new Promise(() => {}));

    let settled = false;
    const promise = flushRemote().then((value) => {
      settled = true;
      return value;
    });

    await vi.advanceTimersByTimeAsync(2249);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    await expect(promise).resolves.toBe(false);
  });

  it("returns false and does not throw when Sentry.flush rejects", async () => {
    flush.mockRejectedValue(new Error("boom"));

    await expect(flushRemote()).resolves.toBe(false);
  });

  it("passes a custom timeoutMs to flush and times out at timeoutMs + 250", async () => {
    flush.mockReturnValue(new Promise(() => {}));

    let settled = false;
    const promise = flushRemote(500).then((value) => {
      settled = true;
      return value;
    });

    await vi.advanceTimersByTimeAsync(749);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    await expect(promise).resolves.toBe(false);

    expect(flush).toHaveBeenCalledWith(500);
  });
});
