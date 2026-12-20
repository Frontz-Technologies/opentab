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
 * Read-only paths that keep an existing session working. They are allowed
 * when the store is down; every other path, including ones a plugin adds
 * later, is refused. Exact match on the path Better Auth puts in the key.
 */
const FAIL_OPEN_PATHS = new Set(["/get-session", "/list-sessions"]);

/** Better Auth builds the key as `<ip>|<path>`. */
function pathOf(key: string): string {
  return key.slice(key.indexOf("|") + 1);
}

/**
 * Better Auth `rateLimit.customStorage` on Redis, one fixed window per rule.
 * The Redis key is an HMAC of Better Auth's key: it holds neither the client
 * IP nor reset tokens that appear in paths, and every instance derives the
 * same key. When the store is down, only the session reads above are allowed.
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
