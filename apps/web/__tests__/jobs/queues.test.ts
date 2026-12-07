import { EventEmitter } from "node:events";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Fake ioredis client: starts offline, goes "ready" on demand.
class FakeRedis extends EventEmitter {
  status = "connecting";
  static last: FakeRedis | null = null;
  constructor() {
    super();
    FakeRedis.last = this;
  }
  goReady() {
    this.status = "ready";
    this.emit("ready");
  }
}

const { addMock, QueueMock, useFake } = vi.hoisted(() => ({
  addMock: vi.fn(),
  QueueMock: vi.fn(),
  useFake: { on: true },
}));

vi.mock("ioredis", async (importOriginal) => {
  const real = await importOriginal<typeof import("ioredis")>();
  return {
    default: function (...args: ConstructorParameters<typeof real.default>) {
      return useFake.on ? new FakeRedis() : new real.default(...args);
    },
  };
});
vi.mock("bullmq", () => ({ Queue: QueueMock }));

beforeEach(() => {
  useFake.on = true;
  FakeRedis.last = null;
  addMock.mockReset().mockResolvedValue({ id: "job-1" });
  QueueMock.mockReset().mockImplementation(function () {
    return { add: addMock, on: vi.fn() };
  });
  vi.resetModules();
  process.env.REDIS_URL = "redis://localhost:6379";
});

afterEach(() => {
  vi.useRealTimers();
});

const payload = { orgId: "o", expenseId: "e", filePaths: [] };

describe("enqueue", () => {
  it("creates one Queue per name and calls .add with the payload + retry opts", async () => {
    const { enqueue } = await import("../../lib/jobs/queues");
    const pending = enqueue("delete-expense-files", payload);
    FakeRedis.last!.goReady();
    await expect(pending).resolves.toEqual({ id: "job-1" });

    expect(QueueMock).toHaveBeenCalledWith(
      "delete-expense-files",
      expect.any(Object),
    );
    expect(addMock).toHaveBeenCalledWith(
      "delete-expense-files",
      payload,
      expect.objectContaining({
        attempts: expect.any(Number),
        backoff: expect.any(Object),
      }),
    );
  });

  it("reuses the same Queue instance across calls", async () => {
    const { enqueue } = await import("../../lib/jobs/queues");
    const first = enqueue("delete-expense-files", payload);
    FakeRedis.last!.goReady();
    await first;
    await enqueue("delete-expense-files", { ...payload, expenseId: "e2" });
    expect(QueueMock).toHaveBeenCalledTimes(1);
  });

  it("throws a clear error when REDIS_URL is unset", async () => {
    delete process.env.REDIS_URL;
    const { enqueue } = await import("../../lib/jobs/queues");
    await expect(
      enqueue("cleanup-temp-files", { ageHours: 24 }),
    ).rejects.toThrow(/REDIS_URL/);
  });

  it("rejects with QueueUnavailableError when Redis never comes up, then works once it does", async () => {
    vi.useFakeTimers();
    const { enqueue, QueueUnavailableError, PRODUCER_TIMEOUT_MS } =
      await import("../../lib/jobs/queues");

    const down = enqueue("delete-expense-files", payload);
    const assertion = expect(down).rejects.toBeInstanceOf(
      QueueUnavailableError,
    );
    await vi.advanceTimersByTimeAsync(PRODUCER_TIMEOUT_MS);
    await assertion;
    expect(addMock).not.toHaveBeenCalled();

    FakeRedis.last!.goReady();
    await expect(enqueue("delete-expense-files", payload)).resolves.toEqual({
      id: "job-1",
    });
    expect(addMock).toHaveBeenCalledTimes(1);
  });

  it("wraps a failed add (Redis dropped mid-flight) in QueueUnavailableError", async () => {
    const { enqueue, QueueUnavailableError } =
      await import("../../lib/jobs/queues");
    addMock.mockRejectedValueOnce(new Error("Stream isn't writeable"));
    const pending = enqueue("delete-expense-files", payload);
    FakeRedis.last!.goReady();
    await expect(pending).rejects.toBeInstanceOf(QueueUnavailableError);
  });

  it("logs a connection outage once, not on every retry", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { enqueue } = await import("../../lib/jobs/queues");
    const pending = enqueue("delete-expense-files", payload);
    const client = FakeRedis.last!;
    for (let i = 0; i < 5; i++) client.emit("error", new Error("ECONNREFUSED"));
    client.goReady();
    await pending;
    const outageLogs = warn.mock.calls.filter((c) =>
      String(c[0]).includes("redis unavailable"),
    );
    expect(outageLogs).toHaveLength(1);
    warn.mockRestore();
  });
});

describe("enqueue against a port nobody listens on", () => {
  it("rejects in time with QueueUnavailableError", async () => {
    useFake.on = false;
    process.env.REDIS_URL = "redis://127.0.0.1:1";
    const { enqueue, QueueUnavailableError, PRODUCER_TIMEOUT_MS } =
      await import("../../lib/jobs/queues");
    const started = Date.now();
    await expect(
      enqueue("delete-expense-files", payload),
    ).rejects.toBeInstanceOf(QueueUnavailableError);
    expect(Date.now() - started).toBeLessThan(PRODUCER_TIMEOUT_MS + 2000);
    expect(QueueMock).not.toHaveBeenCalled();
  }, 15_000);
});
