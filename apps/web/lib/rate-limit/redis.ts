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

const FIRST_CONNECT_WAIT_MS = 2000;

interface ClientState {
  everReady: boolean;
  /** The one wait for the first connection, shared by all callers. */
  firstConnect: Promise<void> | null;
}

const states = new WeakMap<IORedis, ClientState>();

function stateOf(redis: IORedis): ClientState {
  let state = states.get(redis);
  if (!state) {
    const created: ClientState = {
      everReady: redis.status === "ready",
      firstConnect: null,
    };
    redis.on("ready", () => {
      created.everReady = true;
    });
    states.set(redis, created);
    state = created;
  }
  return state;
}

function waitForFirstConnect(redis: IORedis): Promise<void> {
  if (redis.status === "wait") return redis.connect();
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
 * The client has no offline queue, so a call made while it is still making
 * its first connection would be refused. Callers share one bounded wait for
 * that connection. A client that was ready once and lost it is refused at
 * once, so an outage does not slow requests.
 */
export async function whenReady(redis: IORedis): Promise<void> {
  if (redis.status === "ready") return;
  const state = stateOf(redis);
  if (state.everReady) throw new Error(`redis ${redis.status}`);
  state.firstConnect ??= waitForFirstConnect(redis).finally(() => {
    state.firstConnect = null;
  });
  await state.firstConnect;
}
