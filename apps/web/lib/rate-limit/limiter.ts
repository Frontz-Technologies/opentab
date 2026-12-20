import type IORedis from "ioredis";
import {
  RateLimiterRedis,
  RateLimiterUnion,
  type RateLimiterRes,
} from "rate-limiter-flexible";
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
  /**
   * A short second window checked with the first. A fixed window lets a caller
   * spend the limit at its end and again at its start; the burst window caps
   * what can be spent that fast.
   */
  burst?: { points: number; windowSec: number };
}

let outageLogged = false;

/**
 * A fixed-window limit shared by every app instance through Redis. When Redis
 * cannot be reached the call is refused (`unavailable: true`), never allowed.
 */
export function createRateLimit(options: RateLimitOptions): RateLimit {
  let limiter: RateLimiterUnion | undefined;
  const build = (redis: IORedis) => {
    const make = (suffix: string, points: number, duration: number) =>
      new RateLimiterRedis({
        storeClient: redis,
        keyPrefix: `rl:${options.name}${suffix}`,
        points,
        duration,
      });
    const { burst } = options;
    return new RateLimiterUnion(
      make("", options.points, options.windowSec),
      ...(burst ? [make(":burst", burst.points, burst.windowSec)] : []),
    );
  };
  return {
    async consume(key) {
      try {
        const redis = options.redis ?? getFailFastRedis();
        await whenReady(redis);
        limiter ??= build(redis);
        const res = await limiter.consume(key);
        outageLogged = false;
        return {
          ok: true,
          remaining: Math.min(
            ...Object.values(res).map((r) => r.remainingPoints),
          ),
        };
      } catch (rejection) {
        // The union rejects with the refusing limiters' results by name; a
        // store failure shows up as an Error among them or on its own.
        const parts: unknown[] =
          rejection instanceof Error ? [rejection] : Object.values(rejection!);
        const failure = parts.find((p) => p instanceof Error) as
          Error | undefined;
        if (failure) {
          // One line per outage, not per request.
          if (!outageLogged) {
            outageLogged = true;
            log.warn("rate_limit.store_unavailable", {
              limit: options.name,
              errorMessage: failure.message,
            });
          }
          return {
            ok: false,
            unavailable: true,
            retryAfterSec: UNAVAILABLE_RETRY_SEC,
          };
        }
        const msBeforeNext = Math.max(
          ...(parts as RateLimiterRes[]).map((r) => r.msBeforeNext),
        );
        return {
          ok: false,
          unavailable: false,
          retryAfterSec: Math.max(1, Math.ceil(msBeforeNext / 1000)),
        };
      }
    },
  };
}
