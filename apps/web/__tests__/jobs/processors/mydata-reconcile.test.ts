import { beforeEach, describe, expect, it, vi } from "vitest";

const { reconcile } = vi.hoisted(() => ({ reconcile: vi.fn() }));

vi.mock("../../../lib/jobs/mydata-schedulers", () => ({
  reconcileMydataSchedulers: reconcile,
}));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { processMydataReconcile } from "../../../lib/jobs/processors/mydata-reconcile";

describe("processMydataReconcile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the result of the reconcile and calls it once", async () => {
    reconcile.mockResolvedValue({ scheduled: 3, removed: 1 });
    await expect(processMydataReconcile()).resolves.toEqual({
      scheduled: 3,
      removed: 1,
    });
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it("lets a failure through so the job shows as failed", async () => {
    reconcile.mockRejectedValue(new Error("redis down"));
    await expect(processMydataReconcile()).rejects.toThrow("redis down");
  });
});
