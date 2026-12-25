import { beforeEach, describe, expect, it, vi } from "vitest";

const { info } = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info, warn: vi.fn(), error: vi.fn() }),
}));

import { processPurgeProposals } from "../../../lib/jobs/processors/purge-proposals";

describe("processPurgeProposals", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the count the purge reports and logs it", async () => {
    const purge = vi.fn().mockResolvedValue(3);
    await expect(
      processPurgeProposals({ purgeProposals: purge }),
    ).resolves.toEqual({ deleted: 3 });
    expect(info).toHaveBeenCalledWith("purged proposals", { count: 3 });
  });

  it("lets a failure through: the job logs and throws", async () => {
    const purge = vi.fn().mockRejectedValue(new Error("denied"));
    await expect(
      processPurgeProposals({ purgeProposals: purge }),
    ).rejects.toThrow("denied");
  });
});
