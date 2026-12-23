import { beforeEach, describe, expect, it, vi } from "vitest";

const { info } = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info, warn: vi.fn(), error: vi.fn() }),
}));

import { processPurgeIdempotencyKeys } from "../../../lib/jobs/processors/purge-idempotency-keys";

describe("processPurgeIdempotencyKeys", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the count the purge reports and logs it", async () => {
    const purge = vi.fn().mockResolvedValue(2);
    await expect(
      processPurgeIdempotencyKeys({ purgeIdempotencyKeys: purge }),
    ).resolves.toEqual({ deleted: 2 });
    expect(info).toHaveBeenCalledWith("purged idempotency keys", { count: 2 });
  });

  it("returns zero when nothing was old enough", async () => {
    const purge = vi.fn().mockResolvedValue(0);
    await expect(
      processPurgeIdempotencyKeys({ purgeIdempotencyKeys: purge }),
    ).resolves.toEqual({ deleted: 0 });
  });

  it("lets a failure through: the job logs and throws", async () => {
    const purge = vi.fn().mockRejectedValue(new Error("denied"));
    await expect(
      processPurgeIdempotencyKeys({ purgeIdempotencyKeys: purge }),
    ).rejects.toThrow("denied");
  });
});
