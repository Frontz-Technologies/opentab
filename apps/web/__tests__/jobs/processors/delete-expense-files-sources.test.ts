import { describe, it, expect, vi } from "vitest";

const deleteTempFileMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
);
vi.mock("@/lib/expenses/file-storage", () => ({
  deleteTempFile: deleteTempFileMock,
}));

describe("delete-expense-files processor", () => {
  it("deletes every file it is given", async () => {
    const { processDeleteExpenseFiles } =
      await import("../../../lib/jobs/processors/delete-expense-files");

    const result = await processDeleteExpenseFiles({
      orgId: "org-1",
      expenseId: "exp-1",
      filePaths: ["org-1/expenses/exp-1.pdf"],
    });

    expect(deleteTempFileMock).toHaveBeenCalledWith("org-1/expenses/exp-1.pdf");
    expect(result.deleted).toBe(1);
  });
});
