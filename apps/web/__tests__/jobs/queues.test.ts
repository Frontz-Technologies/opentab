import { EventEmitter } from "node:events";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Fake ioredis client: starts offline, goes "ready" on demand.
class FakeRedis extends EventEmitter {
  status = "connecting";
  opts: Record<string, unknown>;
  static last: FakeRedis | null = null;
  static count = 0;
  ping = vi.fn().mockResolvedValue("PONG");
  constructor(_url: string, opts?: Record<string, unknown>) {
    super();
    FakeRedis.last = this;
    FakeRedis.count += 1;
    this.opts = opts ?? {};
  }
  goReady() {
    this.status = "ready";
    this.emit("ready");
  }
}

const { addMock, waitMock, closeMock, QueueMock, useFake } = vi.hoisted(() => ({
  addMock: vi.fn(),
  waitMock: vi.fn(),
  closeMock: vi.fn(),
  QueueMock: vi.fn(),
  useFake: { on: true },
}));

vi.mock("ioredis", async (importOriginal) => {
  const real = await importOriginal<typeof import("ioredis")>();
  return {
    default: function (...args: ConstructorParameters<typeof real.default>) {
      return useFake.on
        ? new FakeRedis(
            ...(args as unknown as [string, Record<string, unknown>]),
          )
        : new real.default(...args);
    },
  };
});
vi.mock("bullmq", () => ({ Queue: QueueMock }));
vi.mock("../../lib/logging", () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

beforeEach(() => {
  useFake.on = true;
  FakeRedis.last = null;
  FakeRedis.count = 0;
  addMock.mockReset().mockResolvedValue({ id: "job-1" });
  waitMock.mockReset().mockResolvedValue(undefined);
  closeMock.mockReset().mockResolvedValue(undefined);
  QueueMock.mockReset().mockImplementation(function () {
    return {
      add: addMock,
      on: vi.fn(),
      waitUntilReady: waitMock,
      close: closeMock,
    };
  });
  vi.resetModules();
  process.env.REDIS_URL = "redis://localhost:6379";
});

afterEach(() => {
  vi.useRealTimers();
});

const payload = { orgId: "o", expenseId: "e", filePaths: [] };

/** Tracks a promise without awaiting it, so timing can be asserted. */
function track<T>(p: Promise<T>) {
  const state: { settled: boolean; value?: T; error?: unknown } = {
    settled: false,
  };
  void p.then(
    (value) => {
      state.settled = true;
      state.value = value;
    },
    (error) => {
      state.settled = true;
      state.error = error;
    },
  );
  return state;
}

describe("enqueue", () => {
  it("creates a Queue only after the connection is ready and calls .add with the payload + retry opts", async () => {
    const { enqueue } = await import("../../lib/jobs/queues");
    const pending = enqueue("delete-expense-files", payload);
    await Promise.resolve();
    expect(QueueMock).not.toHaveBeenCalled();

    FakeRedis.last!.goReady();
    await expect(pending).resolves.toEqual({ id: "job-1" });

    expect(QueueMock).toHaveBeenCalledWith("delete-expense-files", {
      connection: FakeRedis.last,
      skipVersionCheck: true,
    });
    expect(addMock).toHaveBeenCalledWith(
      "delete-expense-files",
      payload,
      expect.objectContaining({
        attempts: expect.any(Number),
        backoff: expect.any(Object),
      }),
    );
  });

  it("attaches an error listener to a producer Queue", async () => {
    const { enqueue } = await import("../../lib/jobs/queues");
    const pending = enqueue("delete-expense-files", payload);
    FakeRedis.last!.goReady();
    await pending;
    expect(QueueMock.mock.results[0].value.on).toHaveBeenCalledWith(
      "error",
      expect.any(Function),
    );
  });

  it("creates producer Queues with skipVersionCheck so the lazy JobScheduler runs no start-up command", async () => {
    const { enqueue } = await import("../../lib/jobs/queues");
    const pending = enqueue("delete-expense-files", payload);
    FakeRedis.last!.goReady();
    await pending;
    expect(QueueMock).toHaveBeenCalledWith(
      "delete-expense-files",
      expect.objectContaining({ skipVersionCheck: true }),
    );
  });

  it("passes jobId through to add options", async () => {
    const { enqueue } = await import("../../lib/jobs/queues");
    const pending = enqueue("delete-expense-files", payload, {
      jobId: "job-abc",
    });
    FakeRedis.last!.goReady();
    await pending;
    expect(addMock).toHaveBeenCalledWith(
      "delete-expense-files",
      payload,
      expect.objectContaining({ jobId: "job-abc" }),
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

  it("creates only one Queue for two concurrent first calls", async () => {
    const { enqueue } = await import("../../lib/jobs/queues");
    const a = enqueue("delete-expense-files", payload);
    const b = enqueue("delete-expense-files", { ...payload, expenseId: "e2" });
    FakeRedis.last!.goReady();
    await Promise.all([a, b]);
    expect(QueueMock).toHaveBeenCalledTimes(1);
  });

  it("throws a plain error, not an outage error, when REDIS_URL is unset", async () => {
    delete process.env.REDIS_URL;
    const { enqueue } = await import("../../lib/jobs/queues");
    const { QueueUnavailableError } = await import("../../lib/jobs/deadline");
    const failure = await enqueue("cleanup-temp-files", { ageHours: 24 }).then(
      () => null,
      (err: unknown) => err,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toMatch(/REDIS_URL/);
    expect(failure).not.toBeInstanceOf(QueueUnavailableError);
  });

  it("rejects with QueueUnavailableError when Redis never comes up, then works once it does", async () => {
    vi.useFakeTimers();
    const { enqueue } = await import("../../lib/jobs/queues");
    const { QueueUnavailableError, ENQUEUE_DEADLINE_MS } =
      await import("../../lib/jobs/deadline");

    const down = enqueue("delete-expense-files", payload);
    const assertion = expect(down).rejects.toBeInstanceOf(
      QueueUnavailableError,
    );
    await vi.advanceTimersByTimeAsync(ENQUEUE_DEADLINE_MS);
    await assertion;
    expect(QueueMock).not.toHaveBeenCalled();

    FakeRedis.last!.goReady();
    await expect(enqueue("delete-expense-files", payload)).resolves.toEqual({
      id: "job-1",
    });
    expect(addMock).toHaveBeenCalledTimes(1);
  });

  it("end-to-end deadline: a Queue start-up that hangs rejects at the deadline", async () => {
    vi.useFakeTimers();
    const { enqueue } = await import("../../lib/jobs/queues");
    const { QueueUnavailableError, ENQUEUE_DEADLINE_MS } =
      await import("../../lib/jobs/deadline");
    waitMock.mockReturnValue(new Promise(() => {}));

    const pending = enqueue("delete-expense-files", payload);
    FakeRedis.last!.goReady();
    const state = track(pending);

    await vi.advanceTimersByTimeAsync(ENQUEUE_DEADLINE_MS - 1);
    expect(state.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(state.settled).toBe(true);
    expect(state.error).toBeInstanceOf(QueueUnavailableError);
  });

  it("end-to-end deadline: an add that hangs rejects at the deadline", async () => {
    vi.useFakeTimers();
    const { enqueue } = await import("../../lib/jobs/queues");
    const { QueueUnavailableError, ENQUEUE_DEADLINE_MS } =
      await import("../../lib/jobs/deadline");
    addMock.mockReturnValue(new Promise(() => {}));

    const pending = enqueue("delete-expense-files", payload);
    FakeRedis.last!.goReady();
    const state = track(pending);

    await vi.advanceTimersByTimeAsync(ENQUEUE_DEADLINE_MS - 1);
    expect(state.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(state.settled).toBe(true);
    expect(state.error).toBeInstanceOf(QueueUnavailableError);
  });

  it("a Queue whose start-up failed is closed and not cached; the next call starts a new one", async () => {
    const { enqueue, getRegisteredQueues } =
      await import("../../lib/jobs/queues");
    const { QueueUnavailableError } = await import("../../lib/jobs/deadline");

    const boom = new Error("Connection is closed");
    waitMock.mockRejectedValueOnce(boom);

    const pending = enqueue("delete-expense-files", payload);
    FakeRedis.last!.goReady();
    const failure = await pending.then(
      () => null,
      (err: unknown) => err,
    );
    expect(failure).toBeInstanceOf(QueueUnavailableError);
    expect((failure as Error).cause).toBe(boom);
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(getRegisteredQueues()).toEqual([]);

    await expect(enqueue("delete-expense-files", payload)).resolves.toEqual({
      id: "job-1",
    });
    expect(QueueMock).toHaveBeenCalledTimes(2);
    expect(getRegisteredQueues()).toHaveLength(1);
  });

  it("wraps a failed add (Redis dropped mid-flight) in QueueUnavailableError and keeps the Queue cached", async () => {
    const { enqueue } = await import("../../lib/jobs/queues");
    const { QueueUnavailableError } = await import("../../lib/jobs/deadline");
    addMock.mockRejectedValueOnce(new Error("Stream isn't writeable"));
    const pending = enqueue("delete-expense-files", payload);
    FakeRedis.last!.goReady();
    await expect(pending).rejects.toBeInstanceOf(QueueUnavailableError);

    await expect(enqueue("delete-expense-files", payload)).resolves.toEqual({
      id: "job-1",
    });
    expect(QueueMock).toHaveBeenCalledTimes(1);
  });

  it("a late rejection after the deadline is not unhandled", async () => {
    vi.useFakeTimers();
    const { enqueue } = await import("../../lib/jobs/queues");
    const { QueueUnavailableError, ENQUEUE_DEADLINE_MS } =
      await import("../../lib/jobs/deadline");

    let rejectAdd: (err: Error) => void = () => {};
    addMock.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectAdd = reject;
      }),
    );

    const pending = enqueue("delete-expense-files", payload);
    FakeRedis.last!.goReady();
    const assertion = expect(pending).rejects.toBeInstanceOf(
      QueueUnavailableError,
    );
    await vi.advanceTimersByTimeAsync(ENQUEUE_DEADLINE_MS);
    await assertion;

    const spy = vi.fn();
    process.on("unhandledRejection", spy);
    try {
      rejectAdd(new Error("late failure"));
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
      await Promise.resolve();
      expect(spy).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", spy);
    }
  });
});

describe("pingRedis", () => {
  it("resolves with Redis's reply once the connection is ready", async () => {
    const { pingRedis } = await import("../../lib/jobs/queues");
    const pending = pingRedis();
    FakeRedis.last!.goReady();
    await expect(pending).resolves.toBe("PONG");
    expect(FakeRedis.last!.ping).toHaveBeenCalledTimes(1);
  });

  it("rejects with QueueUnavailableError at the deadline when Redis never comes up", async () => {
    vi.useFakeTimers();
    const { pingRedis } = await import("../../lib/jobs/queues");
    const { QueueUnavailableError, ENQUEUE_DEADLINE_MS } =
      await import("../../lib/jobs/deadline");

    const pending = pingRedis();
    const assertion = expect(pending).rejects.toBeInstanceOf(
      QueueUnavailableError,
    );
    await vi.advanceTimersByTimeAsync(ENQUEUE_DEADLINE_MS);
    await assertion;
    expect(FakeRedis.last!.ping).not.toHaveBeenCalled();
  });

  it("rejects before the enqueue deadline so the health route answers within it", async () => {
    vi.useFakeTimers();
    const { pingRedis } = await import("../../lib/jobs/queues");
    const { QueueUnavailableError, ENQUEUE_DEADLINE_MS } =
      await import("../../lib/jobs/deadline");
    const pending = pingRedis();
    const assertion = expect(pending).rejects.toBeInstanceOf(
      QueueUnavailableError,
    );
    let settled = false;
    pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await vi.advanceTimersByTimeAsync(ENQUEUE_DEADLINE_MS - 500 - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    await assertion;
    expect(FakeRedis.last!.ping).not.toHaveBeenCalled();
  });

  it("does not PING after its deadline when Redis comes back later", async () => {
    vi.useFakeTimers();
    const { pingRedis } = await import("../../lib/jobs/queues");
    const { QueueUnavailableError, ENQUEUE_DEADLINE_MS } =
      await import("../../lib/jobs/deadline");

    const pending = pingRedis();
    const assertion = expect(pending).rejects.toBeInstanceOf(
      QueueUnavailableError,
    );
    await vi.advanceTimersByTimeAsync(ENQUEUE_DEADLINE_MS);
    await assertion;

    FakeRedis.last!.goReady();
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeRedis.last!.ping).not.toHaveBeenCalled();
  });
});

describe("worker mode", () => {
  it("uses the patient connection, does not wait for ready and has no deadline", async () => {
    vi.useFakeTimers();
    const { enqueue, runAsWorker } = await import("../../lib/jobs/queues");
    runAsWorker();

    addMock.mockReturnValue(
      new Promise((resolve) => {
        setTimeout(() => resolve({ id: "job-1" }), 60_000);
      }),
    );

    const state = track(enqueue("delete-expense-files", payload));

    await vi.advanceTimersByTimeAsync(30_000);
    expect(state.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(state.settled).toBe(true);
    expect(state.value).toEqual({ id: "job-1" });

    expect(FakeRedis.count).toBe(1);
    expect(FakeRedis.last!.opts).toMatchObject({ maxRetriesPerRequest: null });
    expect(FakeRedis.last!.opts).not.toHaveProperty("enableOfflineQueue");
  });

  it("attaches an error listener to a worker Queue", async () => {
    const { enqueue, runAsWorker } = await import("../../lib/jobs/queues");
    runAsWorker();
    await enqueue("delete-expense-files", payload);
    expect(QueueMock.mock.results[0].value.on).toHaveBeenCalledWith(
      "error",
      expect.any(Function),
    );
  });

  it("runAsWorker throws once a producer Queue exists", async () => {
    const { enqueue, runAsWorker } = await import("../../lib/jobs/queues");
    const pending = enqueue("delete-expense-files", payload);
    FakeRedis.last!.goReady();
    await pending;
    expect(() => runAsWorker()).toThrow(/before any queue/);
  });
});

describe("enqueue against a port nobody listens on", () => {
  it("rejects in time with QueueUnavailableError", async () => {
    useFake.on = false;
    process.env.REDIS_URL = "redis://127.0.0.1:1";
    const { enqueue } = await import("../../lib/jobs/queues");
    const { QueueUnavailableError, ENQUEUE_DEADLINE_MS } =
      await import("../../lib/jobs/deadline");
    const started = Date.now();
    await expect(
      enqueue("delete-expense-files", payload),
    ).rejects.toBeInstanceOf(QueueUnavailableError);
    expect(Date.now() - started).toBeLessThan(ENQUEUE_DEADLINE_MS + 2000);
    expect(QueueMock).not.toHaveBeenCalled();
  }, 15_000);
});
