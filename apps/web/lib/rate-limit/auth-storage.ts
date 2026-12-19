import type IORedis from "ioredis";
import { createRateLimit, type RateLimit } from "./limiter";

interface AuthRule {
  /** Seconds. */
  window: number;
  max: number;
}

/**
 * Better Auth `rateLimit.customStorage` on Redis. Better Auth passes the rule
 * per call, so one limit is kept per rule. A throw here would be a 500 on
 * sign-in, so a store failure answers "not allowed" and the client sees the
 * usual "try again" refusal.
 */
export function createAuthRateLimitStorage(redis?: IORedis) {
  const limits = new Map<string, RateLimit>();
  return {
    async consume(key: string, rule: AuthRule) {
      const id = `${rule.window}s-${rule.max}`;
      let limit = limits.get(id);
      if (!limit) {
        limit = createRateLimit({
          name: `auth:${id}`,
          points: rule.max,
          windowSec: rule.window,
          redis,
        });
        limits.set(id, limit);
      }
      const res = await limit.consume(key);
      return res.ok
        ? { allowed: true, retryAfter: null }
        : { allowed: false, retryAfter: res.retryAfterSec };
    },
  };
}
