import type IORedis from "ioredis";
import { RateLimiterRedis } from "rate-limiter-flexible";
import { createLogger } from "@/lib/logging";
import { getFailFastRedis, whenReady } from "@/lib/redis";

const log = createLogger("rate-limit");

/** Wait suggested to a caller refused because the store is down. */
export const UNAVAILABLE_RETRY_SEC = 5;

export type RateLimitResult =
  | { ok: true; remaining: number }
  | { ok: false; unavailable: false; retryAfterSec: number }
  | { ok: false; unavailable: true; retryAfterSec: number };

export interface RateLimit {
  /** Counts one call for `key`. Never throws: a store failure refuses. */
  consume(key: string): Promise<RateLimitResult>;
}

export interface RateLimitOptions {
  /** Names the limit in Redis; limits with different rules need different names. */
  name: string;
  points: number;
  windowSec: number;
  /** Redis connection. Defaults to the shared one. */
  redis?: IORedis;
}

/**
 * A fixed-window limit shared by every app instance through Redis. When Redis
 * cannot be reached the call is refused (`unavailable: true`), never allowed.
 */
export function createRateLimit(options: RateLimitOptions): RateLimit {
  let limiter: RateLimiterRedis | undefined;
  return {
    async consume(key) {
      try {
        const redis = options.redis ?? getFailFastRedis();
        await whenReady(redis);
        limiter ??= new RateLimiterRedis({
          storeClient: redis,
          keyPrefix: `rl:${options.name}`,
          points: options.points,
          duration: options.windowSec,
        });
        const res = await limiter.consume(key);
        return { ok: true, remaining: res.remainingPoints };
      } catch (rejection) {
        // The library rejects with an Error for a store failure and with a
        // RateLimiterRes when the limit is spent.
        if (rejection instanceof Error) {
          log.warn("rate_limit.store_unavailable", {
            limit: options.name,
            errorMessage: rejection.message,
          });
          return {
            ok: false,
            unavailable: true,
            retryAfterSec: UNAVAILABLE_RETRY_SEC,
          };
        }
        const msBeforeNext = (rejection as { msBeforeNext: number })
          .msBeforeNext;
        return {
          ok: false,
          unavailable: false,
          retryAfterSec: Math.max(1, Math.ceil(msBeforeNext / 1000)),
        };
      }
    },
  };
}
