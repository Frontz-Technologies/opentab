import { describe, it, expect, vi } from "vitest";

const deleteTempFileMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
);
vi.mock("@/lib/expenses/file-storage", () => ({
  deleteTempFile: deleteTempFileMock,
}));

describe("delete-stored-files processor", () => {
  it("deletes every file it is given", async () => {
    const { processDeleteStoredFiles } =
      await import("../../../lib/jobs/processors/delete-stored-files");

    const result = await processDeleteStoredFiles({
      orgId: "org-1",
      ownerId: "exp-1",
      filePaths: ["org-1/expenses/exp-1.pdf"],
    });

    expect(deleteTempFileMock).toHaveBeenCalledWith("org-1/expenses/exp-1.pdf");
    expect(result.deleted).toBe(1);
  });
});
