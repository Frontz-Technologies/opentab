import { createHmac } from "node:crypto";
import type IORedis from "ioredis";
import { createRateLimit, type RateLimit } from "./limiter";

interface AuthRule {
  /** Seconds. */
  window: number;
  max: number;
}

export interface AuthStorageOptions {
  /** Keys the Redis key hash: the secret Better Auth itself uses. */
  secret: string | undefined;
  redis?: IORedis;
}

/**
 * Allowed when the store is down; every other path, later plugins' too, is
 * refused. Exact match on the path in Better Auth's key.
 */
const FAIL_OPEN_PATHS = new Set(["/get-session", "/list-sessions"]);

/** Better Auth builds the key as `<ip>|<path>`. */
function pathOf(key: string): string {
  return key.slice(key.indexOf("|") + 1);
}

/**
 * The Redis key is an HMAC, so it holds no client IP or reset token and every
 * instance derives the same one.
 */
export function createAuthRateLimitStorage(options: AuthStorageOptions) {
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
          redis: options.redis,
        });
        limits.set(id, limit);
      }
      // Thrown on use, not at import, so a build without the secret still works.
      if (!options.secret) {
        throw new Error(
          "BETTER_AUTH_SECRET is required to key the auth limits",
        );
      }
      const hashed = createHmac("sha256", options.secret)
        .update(key)
        .digest("hex");
      const res = await limit.consume(hashed);
      if (res.ok) return { allowed: true, retryAfter: null };
      if (res.unavailable && FAIL_OPEN_PATHS.has(pathOf(key))) {
        return { allowed: true, retryAfter: null };
      }
      return { allowed: false, retryAfter: res.retryAfterSec };
    },
  };
}
