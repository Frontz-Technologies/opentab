import IORedis from "ioredis";
import { createLogger } from "../logging";

const log = createLogger("jobs:producer");

let producer: IORedis | null = null;
let outageLogged = false;
let readyWaiter: Promise<void> | null = null;

/** The configured Redis URL. A missing one is a config error, not an outage. */
export function requireRedisUrl(): string {
  const url = process.env.REDIS_URL;
  if (!url) {
    throw new Error(
      "REDIS_URL not set — cannot enqueue jobs. Configure it in .env.local or your deployment.",
    );
  }
  return url;
}

/**
 * The web app's connection for adding jobs. It fails fast: with no offline
 * queue a command sent while Redis is down is rejected at once, and it is
 * never delivered later (no double run). The default retry strategy keeps
 * reconnecting forever, which is how later calls work again by themselves.
 */
export function getProducerConnection(): IORedis {
  if (producer) return producer;
  const client = new IORedis(requireRedisUrl(), {
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    connectTimeout: 2000,
    commandTimeout: 2500,
  });
  // Without a listener ioredis prints "Unhandled error event" on every retry.
  // Warn once per outage, and once more when Redis is back.
  client.on("error", (err: Error) => {
    if (outageLogged) return;
    outageLogged = true;
    log.warn("redis unavailable for job producer", {
      errorMessage: err.message,
    });
  });
  client.on("ready", () => {
    if (outageLogged) log.info("redis available again for job producer");
    outageLogged = false;
  });
  producer = client;
  return client;
}

/**
 * Resolves when the client is ready. Never rejects and has no timer: the
 * caller sets the deadline. One shared promise, so callers that give up do not
 * pile up listeners during a long outage.
 */
export function waitForReady(client: IORedis): Promise<void> {
  if (client.status === "ready") return Promise.resolve();
  readyWaiter ??= new Promise<void>((resolve) => {
    client.once("ready", () => {
      readyWaiter = null;
      resolve();
    });
  });
  return readyWaiter;
}
