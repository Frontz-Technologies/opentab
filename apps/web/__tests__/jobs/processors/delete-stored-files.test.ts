import { describe, it, expect, vi, beforeEach } from "vitest";

const deleteTempFileMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
);
vi.mock("@/lib/expenses/file-storage", () => ({
  deleteTempFile: deleteTempFileMock,
}));
const errorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: errorMock }),
}));

beforeEach(() => {
  deleteTempFileMock.mockClear();
  errorMock.mockClear();
});

describe("delete-stored-files processor", () => {
  it("calls deleteTempFile once per file path in the payload", async () => {
    const { processDeleteStoredFiles } =
      await import("../../../lib/jobs/processors/delete-stored-files");

    const result = await processDeleteStoredFiles({
      orgId: "org-1",
      ownerId: "exp-1",
      filePaths: [
        "org-1/expenses/b.pdf",
        "org-1/expenses/c.pdf",
        "org-1/expenses/d.pdf",
      ],
    });

    expect(deleteTempFileMock).toHaveBeenCalledTimes(3);
    expect(deleteTempFileMock).toHaveBeenNthCalledWith(
      1,
      "org-1/expenses/b.pdf",
    );
    expect(deleteTempFileMock).toHaveBeenNthCalledWith(
      2,
      "org-1/expenses/c.pdf",
    );
    expect(deleteTempFileMock).toHaveBeenNthCalledWith(
      3,
      "org-1/expenses/d.pdf",
    );
    expect(result.deleted).toBe(3);
  });

  // Rejects invalid payloads so a poisoned Redis value can't trigger a
  // path-traversal delete.
  it("throws on missing orgId / ownerId / filePaths shape", async () => {
    const { processDeleteStoredFiles } =
      await import("../../../lib/jobs/processors/delete-stored-files");
    await expect(
      processDeleteStoredFiles({
        orgId: "",
        ownerId: "exp-1",
        filePaths: [],
      } as { orgId: string; ownerId: string; filePaths: string[] }),
    ).rejects.toThrow();
    await expect(
      processDeleteStoredFiles({
        orgId: "org-1",
        ownerId: "exp-1",
        filePaths: ["../../etc/passwd"],
      }),
    ).rejects.toThrow();
    expect(deleteTempFileMock).not.toHaveBeenCalled();
  });

  it("returns deleted=0 for an empty file list", async () => {
    const { processDeleteStoredFiles } =
      await import("../../../lib/jobs/processors/delete-stored-files");
    const result = await processDeleteStoredFiles({
      orgId: "org-1",
      ownerId: "exp-1",
      filePaths: [],
    });
    expect(deleteTempFileMock).not.toHaveBeenCalled();
    expect(result.deleted).toBe(0);
  });

  const failing = async (finalAttempt: boolean) => {
    const { processDeleteStoredFiles } =
      await import("../../../lib/jobs/processors/delete-stored-files");
    deleteTempFileMock.mockRejectedValueOnce(new Error("storage down"));
    await expect(
      processDeleteStoredFiles(
        {
          orgId: "org-1",
          ownerId: "exp-1",
          filePaths: ["org-1/expenses/a.pdf"],
        },
        { jobId: "j1", finalAttempt },
      ),
    ).rejects.toThrow("storage down");
  };

  it("says on the last try which job is left to retry", async () => {
    await failing(true);
    expect(errorMock).toHaveBeenCalledWith(
      "delete-stored-files gave up: retry the failed job",
      expect.objectContaining({ jobId: "j1", orgId: "org-1" }),
    );
  });

  it("only rethrows while tries are left", async () => {
    await failing(false);
    expect(errorMock).not.toHaveBeenCalled();
  });
});
