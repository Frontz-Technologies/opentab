import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SystemJobContext } from "@/lib/jobs/define-job";
import { processSweepFiles } from "@/lib/jobs/processors/sweep-files";

const mocks = vi.hoisted(() => ({ sweepOrgFiles: vi.fn() }));

vi.mock("@/lib/files", () => ({ sweepOrgFiles: mocks.sweepOrgFiles }));

const ORGS = ["a", "b", "c"];

function context() {
  const inOrgs = new Map(ORGS.map((id) => [id, vi.fn()]));
  const forEachOrg = async (
    ids: string[],
    fn: (orgId: string, inOrg: unknown) => Promise<void>,
  ) => {
    const failed: string[] = [];
    for (const orgId of ids) {
      await fn(orgId, inOrgs.get(orgId)).catch(() => failed.push(orgId));
    }
    return { failed };
  };
  const system = { orgsWithFiles: vi.fn(async () => ORGS) };
  return {
    ctx: { system, forEachOrg } as unknown as SystemJobContext,
    inOrgs,
  };
}

describe("sweep-files processor", () => {
  beforeEach(() => {
    mocks.sweepOrgFiles.mockReset().mockResolvedValue({
      removed: 1,
      expired: 2,
    });
  });

  it("sweeps every organisation that has files and adds up the counts", async () => {
    const { ctx, inOrgs } = context();

    expect(await processSweepFiles(ctx)).toEqual({ removed: 3, expired: 6 });

    for (const orgId of ORGS) {
      expect(mocks.sweepOrgFiles).toHaveBeenCalledWith(
        inOrgs.get(orgId),
        orgId,
      );
    }
  });

  it("goes on when one organisation fails", async () => {
    const { ctx } = context();
    mocks.sweepOrgFiles.mockImplementation(async (_, orgId: string) => {
      if (orgId === "b") throw new Error("boom");
      return { removed: 1, expired: 2 };
    });

    expect(await processSweepFiles(ctx)).toEqual({ removed: 2, expired: 4 });
  });
});
