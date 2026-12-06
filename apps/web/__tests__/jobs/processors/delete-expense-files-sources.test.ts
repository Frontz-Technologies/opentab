import { describe, it, expect, vi, beforeEach } from "vitest";

const deleteTempFileMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
);
vi.mock("@/lib/expenses/file-storage", () => ({
  deleteTempFile: deleteTempFileMock,
}));

beforeEach(() => deleteTempFileMock.mockClear());

describe("delete-expense-files processor: shared source files", () => {
  it("never deletes files under <orgId>/sources/ but still deletes expense files", async () => {
    const { processDeleteExpenseFiles } =
      await import("../../../lib/jobs/processors/delete-expense-files");
    const sourcePath = `org-1/sources/${"a".repeat(64)}.pdf`;

    const result = await processDeleteExpenseFiles({
      orgId: "org-1",
      expenseId: "exp-1",
      filePaths: ["org-1/expenses/exp-1.pdf", sourcePath],
    });

    expect(deleteTempFileMock).toHaveBeenCalledTimes(1);
    expect(deleteTempFileMock).toHaveBeenCalledWith("org-1/expenses/exp-1.pdf");
    expect(deleteTempFileMock).not.toHaveBeenCalledWith(sourcePath);
    expect(result.deleted).toBe(1);
  });
});
