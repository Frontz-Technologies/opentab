import IORedis from "ioredis";
import { createLogger } from "../logging";

const log = createLogger("jobs:producer");

let producer: IORedis | null = null;
let outageLogged = false;
let readyWaiter: Promise<void> | null = null;

// ioredis throws an AggregateError with an empty message when localhost resolves to both ::1 and 127.0.0.1.
function describeRedisError(err: unknown): string {
  if (typeof err !== "object" || err === null) return "unknown error";

  const obj = err as Record<string, unknown>;

  if (typeof obj.message === "string" && obj.message.length > 0)
    return obj.message;

  if (Array.isArray(obj.errors)) {
    const parts: string[] = [];
    for (const e of obj.errors) {
      if (e === null || typeof e !== "object") continue;
      const entry = e as Record<string, unknown>;
      if (typeof entry.message === "string" && entry.message.length > 0) {
        parts.push(entry.message);
      } else if (typeof entry.code === "string" && entry.code.length > 0) {
        parts.push(entry.code);
      }
    }
    if (parts.length > 0) return parts.join(", ");
  }

  if (typeof obj.code === "string" && obj.code.length > 0) return obj.code;
  if (typeof obj.name === "string" && obj.name.length > 0) return obj.name;

  return "unknown error";
}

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
      errorMessage: describeRedisError(err),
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
