import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  findRecoveryPoint,
  pruneRecoveryPoints,
  saveRecoveryPoint,
} from "@/lib/jobs/backup/repository";
import { runBackupTool } from "@/lib/jobs/backup/tools";

vi.mock("@/lib/jobs/backup/tools", () => ({ runBackupTool: vi.fn() }));
const run = vi.mocked(runBackupTool);
const pending = "a".repeat(64);
const previous = { id: "b".repeat(64), time: "2025-01-01T00:00:00Z" };
const latest = {
  id: "c".repeat(64),
  original: pending,
  time: "2026-01-01T00:00:00Z",
};
const summary = JSON.stringify({
  message_type: "summary",
  snapshot_id: pending,
});

beforeEach(() => run.mockReset());

describe("recovery point selection", () => {
  it("uses the timestamp for latest, and honors an explicit older ID", async () => {
    run.mockResolvedValue(JSON.stringify([previous, latest]));
    await expect(findRecoveryPoint("tenant")).resolves.toBe(latest.id);
    await expect(findRecoveryPoint("tenant", previous.id)).resolves.toBe(
      previous.id,
    );
    await expect(findRecoveryPoint("tenant", pending)).rejects.toThrow(
      "No matching completed",
    );
  });

  it.each([true, false])(
    "verifies the exact pending ID after tag success=%s",
    async (success) => {
      run.mockResolvedValueOnce(summary);
      if (success) run.mockResolvedValueOnce("");
      else run.mockRejectedValueOnce(new Error("cleanup failed"));
      run.mockResolvedValueOnce(JSON.stringify([previous, latest]));
      await expect(saveRecoveryPoint("scratch", "tenant")).resolves.toBe(
        latest.id,
      );
    },
  );

  it("rejects a successful tag with only unrelated completed snapshots", async () => {
    run
      .mockResolvedValueOnce(summary)
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce(JSON.stringify([previous]));
    await expect(saveRecoveryPoint("scratch", "tenant")).rejects.toThrow(
      "did not mark",
    );
  });

  it("scopes prune and preview to completed snapshots for this host", async () => {
    await pruneRecoveryPoints("tenant", true);
    await pruneRecoveryPoints("tenant");
    const args = [
      "forget",
      "--host",
      "tenant",
      "--tag",
      "opentab-complete-v1",
      "--group-by",
      "host",
      "--keep-daily",
      "30",
      "--keep-monthly",
      "12",
      "--keep-yearly",
      "7",
      "--prune",
    ];
    expect(run.mock.calls.map((call) => call[2])).toEqual([
      [...args, "--dry-run"],
      args,
    ]);
  });
});
