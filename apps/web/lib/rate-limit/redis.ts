import IORedis from "ioredis";
import { createLogger } from "@/lib/logging";

const log = createLogger("rate-limit");

let client: IORedis | null = null;
let outageLogged = false;

/**
 * Shared Redis connection for limits. Fails fast: with no offline queue, a
 * command sent while Redis is down is rejected at once, so a limit check never
 * hangs a request. Throws when REDIS_URL is unset.
 */
export function getRateLimitRedis(): IORedis {
  if (client) return client;
  const url = process.env.REDIS_URL;
  if (!url) throw new Error("REDIS_URL not set");
  const created = new IORedis(url, {
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    connectTimeout: 2000,
    commandTimeout: 2500,
  });
  // Without a listener ioredis prints every retry. Warn once per outage.
  created.on("error", (err: Error) => {
    if (outageLogged) return;
    outageLogged = true;
    log.warn("rate_limit.redis_unavailable", { errorMessage: err.message });
  });
  created.on("ready", () => {
    outageLogged = false;
  });
  client = created;
  return created;
}
