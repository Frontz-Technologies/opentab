import { afterEach, describe, expect, it, vi } from "vitest";
import { createRateLimiter } from "@/lib/ai/rate-limiter";

describe("AI rate limiter", () => {
  it("blocks after the configured limit", () => {
    const limiter = createRateLimiter({ max: 2, windowMs: 60_000 });

    expect(limiter.check("user-1").allowed).toBe(true);
    expect(limiter.check("user-1").allowed).toBe(true);
    expect(limiter.check("user-1").allowed).toBe(false);
  });

  describe("idle keys", () => {
    afterEach(() => vi.useRealTimers());

    it("forgets keys whose calls are all older than the window", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const limiter = createRateLimiter({ max: 2, windowMs: 60_000 });
      for (let i = 0; i < 100; i++) limiter.check(`user-${i}`);
      expect(limiter.size()).toBe(100);

      vi.setSystemTime(Date.now() + 61_000);
      limiter.check("someone-new");
      expect(limiter.size()).toBe(1);
    });

    it("keeps a key that is still inside its window", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const limiter = createRateLimiter({ max: 1, windowMs: 60_000 });
      limiter.check("busy");
      vi.setSystemTime(Date.now() + 30_000);
      limiter.check("other");
      vi.setSystemTime(Date.now() + 31_000);
      limiter.check("third");
      // "busy" is 61 s old and gone; "other" is 31 s old and kept, and still
      // counted against its limit.
      expect(limiter.size()).toBe(2);
      expect(limiter.check("other").allowed).toBe(false);
    });
  });
});
