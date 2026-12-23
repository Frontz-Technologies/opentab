import { describe, expect, it, vi } from "vitest";
import { runAllSteps } from "@/lib/jobs/run-steps";

describe("runAllSteps", () => {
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
});
