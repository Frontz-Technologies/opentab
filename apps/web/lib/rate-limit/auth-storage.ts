import { createHmac } from "node:crypto";
import type IORedis from "ioredis";
import { createRateLimit, type RateLimit } from "./limiter";

interface AuthRule {
  /** Seconds. */
  window: number;
  max: number;
}

export interface AuthStorageOptions {
  /** Keys the Redis key hash. Defaults to the Better Auth secret. */
  secret?: string;
  redis?: IORedis;
}

/**
 * Paths where a spent or unreachable limit must refuse: credentials and
 * account changes. Every other auth path is allowed when the store is down,
 * so an outage does not lock signed-in users out of the app.
 */
const FAIL_CLOSED_PATH =
  /^\/(sign-in|sign-up|change-|request-password-reset|reset-password|forget-password|verify-email|send-verification-email)/;

/** Better Auth builds the key as `<ip>|<path>`. */
function pathOf(key: string): string {
  return key.slice(key.indexOf("|") + 1);
}

/**
 * Better Auth `rateLimit.customStorage` on Redis, one fixed window per rule.
 * The Redis key is an HMAC of Better Auth's key: it holds neither the client
 * IP nor reset tokens that appear in paths, and every instance derives the
 * same key. When the store is down, credential paths are refused and other
 * paths are allowed.
 */
export function createAuthRateLimitStorage(options: AuthStorageOptions = {}) {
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
      const hashed = createHmac(
        "sha256",
        options.secret ?? process.env.BETTER_AUTH_SECRET ?? "",
      )
        .update(key)
        .digest("hex");
      const res = await limit.consume(hashed);
      if (res.ok) return { allowed: true, retryAfter: null };
      if (res.unavailable && !FAIL_CLOSED_PATH.test(pathOf(key))) {
        return { allowed: true, retryAfter: null };
      }
      return { allowed: false, retryAfter: res.retryAfterSec };
    },
  };
}
