import { describe, it, expect, vi, beforeEach } from "vitest";

const { buildMock, failedMock } = vi.hoisted(() => ({
  buildMock: vi.fn(),
  failedMock: vi.fn(),
}));

vi.mock("@/lib/accountant-package", () => ({
  buildPackage: buildMock,
  markPackageFailed: failedMock,
}));
vi.mock("@/lib/tenancy", () => ({
  inOrg: (_scope: unknown, fn: (db: string) => unknown) => fn("tx"),
}));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { UnrecoverableError } from "bullmq";
import { StorageLimitError } from "@/lib/storage";
import { processBuildAccountantPackage } from "@/lib/worker/build-accountant-package";

const orgId = "11111111-1111-4111-8111-111111111111";
const packageId = "22222222-2222-4222-8222-222222222222";

describe("processBuildAccountantPackage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    failedMock.mockResolvedValue(undefined);
  });

  it("builds the package for the payload's org", async () => {
    buildMock.mockResolvedValue({
      entryCount: 1,
      missingCount: 0,
      fileSize: 9,
    });
    const result = await processBuildAccountantPackage({ orgId, packageId });
    expect(buildMock).toHaveBeenCalledWith(orgId, packageId);
    expect(result.entryCount).toBe(1);
    expect(failedMock).not.toHaveBeenCalled();
  });

  it("marks the package failed and rethrows when the build fails", async () => {
    buildMock.mockRejectedValue(new Error("pdf down"));
    await expect(
      processBuildAccountantPackage({ orgId, packageId }),
    ).rejects.toThrow("pdf down");
    expect(failedMock).toHaveBeenCalledWith(orgId, packageId, "tx");
  });

  it("fails the package at once, without retries, when a demo organisation has no room", async () => {
    buildMock.mockRejectedValue(new StorageLimitError());
    await expect(
      processBuildAccountantPackage(
        { orgId, packageId },
        { finalAttempt: false },
      ),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(failedMock).toHaveBeenCalledWith(orgId, packageId, "tx");
  });

  it("keeps the package building while retries are left", async () => {
    buildMock.mockRejectedValue(new Error("pdf down"));
    await expect(
      processBuildAccountantPackage(
        { orgId, packageId },
        { finalAttempt: false },
      ),
    ).rejects.toThrow("pdf down");
    expect(failedMock).not.toHaveBeenCalled();
  });

  it("still rethrows the build error when marking failed also fails", async () => {
    buildMock.mockRejectedValue(new Error("pdf down"));
    failedMock.mockRejectedValue(new Error("db down"));
    await expect(
      processBuildAccountantPackage({ orgId, packageId }),
    ).rejects.toThrow("pdf down");
  });

  it.each([
    {},
    { orgId, packageId: "../x" },
    { orgId: "not-a-uuid", packageId },
    null,
  ])("rejects an invalid payload %#", async (payload) => {
    await expect(processBuildAccountantPackage(payload)).rejects.toThrow();
    expect(buildMock).not.toHaveBeenCalled();
  });
});
