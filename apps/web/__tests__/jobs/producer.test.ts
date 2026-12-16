import { describe, it, expect, vi, beforeEach } from "vitest";

const logs = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("../../lib/logging", () => ({
  createLogger: () => ({
    info: logs.info,
    warn: logs.warn,
    error: logs.error,
  }),
}));

vi.mock("ioredis", async () => {
  const { EventEmitter } = await import("node:events");

  class FakeRedis extends EventEmitter {
    status = "connecting";
    goReady() {
      this.status = "ready";
      this.emit("ready");
    }
  }

  function IORedis(this: unknown, _url: string, opts: unknown) {
    (IORedis as unknown as { lastOpts: unknown }).lastOpts = opts;
    return new FakeRedis();
  }

  return { default: IORedis };
});

type FakeClient = {
  status: string;
  goReady: () => void;
  emit: (event: string, ...args: unknown[]) => boolean;
  listenerCount: (event: string) => number;
};

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  process.env.REDIS_URL = "redis://localhost:6379";
});

describe("jobs producer", () => {
  it("passes fail-fast options and no retryStrategy", async () => {
    const IORedis = (await import("ioredis")).default as unknown as {
      lastOpts?: Record<string, unknown>;
    };
    const mod = await import("../../lib/jobs/producer");

    mod.getProducerConnection();

    const opts = IORedis.lastOpts!;
    expect(opts.enableOfflineQueue).toBe(false);
    expect(opts.autoResendUnfulfilledCommands).toBe(false);
    expect(opts.connectTimeout).toBe(2000);
    expect(opts.commandTimeout).toBe(2500);
    expect("retryStrategy" in opts).toBe(false);
    expect("maxRetriesPerRequest" in opts).toBe(false);
  });

  it("returns the same instance twice", async () => {
    const mod = await import("../../lib/jobs/producer");
    expect(mod.getProducerConnection()).toBe(mod.getProducerConnection());
  });

  it("warns once per outage and logs recovery on ready", async () => {
    const mod = await import("../../lib/jobs/producer");
    const client = mod.getProducerConnection() as unknown as FakeClient;

    for (let i = 0; i < 5; i++) client.emit("error", new Error("boom"));
    expect(logs.warn).toHaveBeenCalledTimes(1);
    expect(logs.warn).toHaveBeenCalledWith(
      "redis unavailable for job producer",
      { errorMessage: "boom" },
    );

    client.goReady();
    expect(logs.info).toHaveBeenCalledTimes(1);

    client.emit("error", new Error("again"));
    expect(logs.warn).toHaveBeenCalledTimes(2);
  });

  it("logs the joined messages of an AggregateError with an empty message", async () => {
    const mod = await import("../../lib/jobs/producer");
    const client = mod.getProducerConnection() as unknown as FakeClient;
    client.emit(
      "error",
      new AggregateError(
        [
          Object.assign(new Error(""), { code: "ECONNREFUSED" }),
          Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:6379"), {
            code: "ECONNREFUSED",
          }),
        ],
        "",
      ),
    );
    expect(logs.warn).toHaveBeenCalledTimes(1);
    expect(logs.warn).toHaveBeenCalledWith(
      "redis unavailable for job producer",
      { errorMessage: "ECONNREFUSED, connect ECONNREFUSED 127.0.0.1:6379" },
    );
  });

  it("logs the code of an AggregateError entry when another entry is null", async () => {
    const mod = await import("../../lib/jobs/producer");
    const client = mod.getProducerConnection() as unknown as FakeClient;
    client.emit(
      "error",
      new AggregateError(
        [null, Object.assign(new Error(""), { code: "ECONNREFUSED" })],
        "",
      ),
    );
    expect(logs.warn).toHaveBeenCalledTimes(1);
    expect(logs.warn).toHaveBeenCalledWith(
      "redis unavailable for job producer",
      { errorMessage: "ECONNREFUSED" },
    );
  });

  it("logs the error name when no entry has a message or code", async () => {
    const mod = await import("../../lib/jobs/producer");
    const client = mod.getProducerConnection() as unknown as FakeClient;
    client.emit("error", new AggregateError([new Error("")], ""));
    expect(logs.warn).toHaveBeenCalledTimes(1);
    expect(logs.warn).toHaveBeenCalledWith(
      "redis unavailable for job producer",
      { errorMessage: "AggregateError" },
    );
  });

  it("does not throw on a non-Error value", async () => {
    const mod = await import("../../lib/jobs/producer");
    const client = mod.getProducerConnection() as unknown as FakeClient;
    client.emit("error", "boom" as unknown as Error);
    expect(logs.warn).toHaveBeenCalledTimes(1);
    expect(logs.warn).toHaveBeenCalledWith(
      "redis unavailable for job producer",
      { errorMessage: "unknown error" },
    );
  });

  it("throws when REDIS_URL is unset", async () => {
    delete process.env.REDIS_URL;
    const mod = await import("../../lib/jobs/producer");
    expect(() => mod.requireRedisUrl()).toThrow(/REDIS_URL/);
  });

  it("waitForReady resolves at once when ready, otherwise waits for ready", async () => {
    const mod = await import("../../lib/jobs/producer");
    const client = mod.getProducerConnection() as unknown as FakeClient;
    let done = false;
    void mod.waitForReady(client as never).then(() => void (done = true));
    await Promise.resolve();
    expect(done).toBe(false);

    client.goReady();
    await Promise.resolve();
    expect(done).toBe(true);
    await expect(mod.waitForReady(client as never)).resolves.toBeUndefined();
  });

  it("waitForReady adds one listener however many callers wait", async () => {
    const mod = await import("../../lib/jobs/producer");
    const client = mod.getProducerConnection() as unknown as FakeClient;
    const before = client.listenerCount("ready");
    for (let i = 0; i < 30; i++) void mod.waitForReady(client as never);
    expect(client.listenerCount("ready")).toBe(before + 1);
  });
});
