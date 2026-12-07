type RateLimiterOptions = {
  max: number;
  windowMs: number;
};

type RateLimiterResult = {
  allowed: boolean;
  remaining: number;
};

export function createRateLimiter({ max, windowMs }: RateLimiterOptions) {
  const buckets = new Map<string, number[]>();
  let lastSweep = Date.now();

  return {
    /** Number of keys held, for tests. */
    size: () => buckets.size,
    check(key: string): RateLimiterResult {
      const now = Date.now();
      const windowStart = now - windowMs;

      // Once per window, drop keys with no call left inside it, so a key that
      // never comes back does not stay in memory.
      if (now - lastSweep >= windowMs) {
        lastSweep = now;
        for (const [k, stamps] of buckets) {
          if (stamps.every((t) => t <= windowStart)) buckets.delete(k);
        }
      }
      const current = (buckets.get(key) ?? []).filter(
        (timestamp) => timestamp > windowStart,
      );

      if (current.length >= max) {
        buckets.set(key, current);
        return {
          allowed: false,
          remaining: 0,
        };
      }

      current.push(now);
      buckets.set(key, current);

      return {
        allowed: true,
        remaining: Math.max(0, max - current.length),
      };
    },
  };
}

export const aiRateLimiter = createRateLimiter({
  max: 20,
  windowMs: 60_000,
});
