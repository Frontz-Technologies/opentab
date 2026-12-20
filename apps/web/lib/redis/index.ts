/**
 * The process-wide fail-fast Redis connection used by the job producer and
 * the rate limits, with readiness helpers.
 */
export {
  getFailFastRedis,
  requireRedisUrl,
  waitForReady,
  whenReady,
} from "./client";
