import { describe, it, expect, vi, afterEach } from "vitest";
import { withDeadline, QueueUnavailableError } from "../../lib/jobs/deadline";

afterEach(() => {
  vi.useRealTimers();
});

describe("withDeadline", () => {
  it("resolves with the value when the promise resolves before the deadline", async () => {
    vi.useFakeTimers();
    await expect(withDeadline(Promise.resolve("ok"), 1000)).resolves.toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects with QueueUnavailableError when the promise never settles", async () => {
    vi.useFakeTimers();
    const never = new Promise<string>(() => {});
    const failure = withDeadline(never, 1000).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await failure).toBeInstanceOf(QueueUnavailableError);
  });

  it("propagates the original error when the promise rejects first", async () => {
    vi.useFakeTimers();
    const err = new Error("boom");
    const failure = withDeadline(Promise.reject(err), 1000).catch(
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(await failure).toBe(err);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not raise an unhandled rejection when the promise rejects after the deadline", async () => {
    vi.useFakeTimers();
    let rejectDeferred: (reason?: unknown) => void = () => {};
    const deferred = new Promise<string>((_, reject) => {
      rejectDeferred = reject;
    });
    const spy = vi.fn();
    process.on("unhandledRejection", spy);
    try {
      const result = withDeadline(deferred, 1000);
      const failure = result.catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await failure).toBeInstanceOf(QueueUnavailableError);
      rejectDeferred(new Error("late"));
      await vi.advanceTimersByTimeAsync(0);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", spy);
    }
  });
});
