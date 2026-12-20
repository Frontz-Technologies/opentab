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

/** In-memory sign-in storage with a fixed window that follows `Date.now`. */
export function fakeAuthStorage() {
  const hits = new Map<string, { count: number; start: number }>();
  return {
    async consume(key: string, rule: { window: number; max: number }) {
      const now = Date.now();
      let hit = hits.get(key);
      if (!hit || now - hit.start >= rule.window * 1000) {
        hit = { count: 0, start: now };
        hits.set(key, hit);
      }
      hit.count += 1;
      return hit.count <= rule.max
        ? { allowed: true as const, retryAfter: null }
        : {
            allowed: false as const,
            retryAfter: Math.ceil(
              (hit.start + rule.window * 1000 - now) / 1000,
            ),
          };
    },
  };
}
