import { beforeEach, describe, expect, it, vi } from "vitest";

const { error } = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error }),
}));

import { runAllSteps } from "@/lib/jobs/run-steps";

describe("runAllSteps", () => {
  beforeEach(() => vi.clearAllMocks());

  it("runs every step in order and resolves when none fails", async () => {
    const order: number[] = [];
    await runAllSteps([
      async () => void order.push(1),
      async () => void order.push(2),
      async () => void order.push(3),
    ]);
    expect(order).toEqual([1, 2, 3]);
  });

  it("runs the later steps when an earlier one fails, then throws the first error", async () => {
    const later = vi.fn().mockResolvedValue(undefined);
    const first = new Error("first");
    await expect(
      runAllSteps([
        async () => {
          throw first;
        },
        later,
        async () => {
          throw new Error("second");
        },
        later,
      ]),
    ).rejects.toBe(first);
    expect(later).toHaveBeenCalledTimes(2);
  });

  it("logs every failing step, not only the first", async () => {
    await expect(
      runAllSteps([
        async () => {
          throw new Error("first");
        },
        async () => undefined,
        async () => {
          throw new Error("second");
        },
      ]),
    ).rejects.toThrow("first");
    expect(error).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenNthCalledWith(1, "job step failed", {
      step: 1,
      err: expect.objectContaining({ message: "first" }),
    });
    expect(error).toHaveBeenNthCalledWith(2, "job step failed", {
      step: 3,
      err: expect.objectContaining({ message: "second" }),
    });
  });
});
