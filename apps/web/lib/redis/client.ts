import IORedis from "ioredis";
import { createLogger } from "../logging";

const log = createLogger("redis");

/** Longest wait for the first connection before a caller is refused. */
const FIRST_CONNECT_WAIT_MS = 2000;

interface ClientState {
  /** True once the client has been ready at least once. */
  everReady: boolean;
  /** The one bounded wait for the first connection, shared by all callers. */
  firstConnect: Promise<void> | null;
  /** The one unbounded wait for the next ready, shared by all callers. */
  nextReady: Promise<void> | null;
}

const states = new WeakMap<IORedis, ClientState>();

function stateOf(redis: IORedis): ClientState {
  let state = states.get(redis);
  if (!state) {
    const created: ClientState = {
      everReady: redis.status === "ready",
      firstConnect: null,
      nextReady: null,
    };
    redis.on("ready", () => {
      created.everReady = true;
    });
    states.set(redis, created);
    state = created;
  }
  return state;
}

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
      "REDIS_URL not set — cannot reach Redis. Configure it in .env.local or your deployment.",
    );
  }
  return url;
}

let shared: IORedis | null = null;
let outageLogged = false;

/**
 * The one fail-fast connection of this process, shared by the job producer and
 * the rate limits. Commands sent while Redis is down are rejected, never
 * queued, so nothing runs twice. Default retry reconnects forever, so later
 * calls recover on their own.
 */
export function getFailFastRedis(): IORedis {
  if (shared) return shared;
  const client = new IORedis(requireRedisUrl(), {
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    connectTimeout: 2000,
    commandTimeout: 2500,
  });
  stateOf(client);
  // Without a listener ioredis prints "Unhandled error event" on every retry.
  // Warn once per outage, and once more when Redis is back.
  client.on("error", (err: Error) => {
    if (outageLogged) return;
    outageLogged = true;
    log.warn("redis unavailable", { errorMessage: describeRedisError(err) });
  });
  client.on("ready", () => {
    if (outageLogged) log.info("redis available again");
    outageLogged = false;
  });
  shared = client;
  return client;
}

/**
 * Resolves when the client is ready; never rejects, the caller sets the
 * deadline. One shared promise so callers that give up do not pile up
 * listeners.
 */
export function waitForReady(client: IORedis): Promise<void> {
  if (client.status === "ready") return Promise.resolve();
  const state = stateOf(client);
  state.nextReady ??= new Promise<void>((resolve) => {
    client.once("ready", () => {
      state.nextReady = null;
      resolve();
    });
  });
  return state.nextReady;
}

function waitForFirstConnect(redis: IORedis): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onReady = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      redis.removeListener("ready", onReady);
      reject(new Error("redis not ready"));
    }, FIRST_CONNECT_WAIT_MS);
    redis.once("ready", onReady);
  });
}

/**
 * Bounded readiness check for callers that refuse instead of wait. While Redis
 * is still making its first connection (down at boot), each caller waits up to
 * the bounded wait for it, all sharing one wait. A client that was ready once
 * and lost the connection is refused at once, so an outage does not slow
 * requests. Rejects when not ready.
 */
export async function whenReady(redis: IORedis): Promise<void> {
  const state = stateOf(redis);
  if (redis.status === "ready") return;
  if (state.everReady) throw new Error(`redis ${redis.status}`);
  state.firstConnect ??= waitForFirstConnect(redis).finally(() => {
    state.firstConnect = null;
  });
  await state.firstConnect;
}
