import type { RateLimit } from "@/lib/rate-limit";

/** In-memory stand-in for the Redis limit, for tests with no Redis. */
export function fakeRateLimit(points: number): RateLimit {
  const counts = new Map<string, number>();
  return {
    async consume(key) {
      const used = (counts.get(key) ?? 0) + 1;
      counts.set(key, used);
      return used <= points
        ? { ok: true, remaining: points - used }
        : { ok: false, unavailable: false, retryAfterSec: 60 };
    },
  };
}

/** A limit whose store is down. */
export const downRateLimit: RateLimit = {
  async consume() {
    return { ok: false, unavailable: true, retryAfterSec: 5 };
  },
};
