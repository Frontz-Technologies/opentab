import { z } from "zod";
import { createLogger } from "@/lib/logging";
import { runBackupTool } from "./tools";

const log = createLogger("backup");
const completeTag = "opentab-complete-v1";
const pendingTag = "opentab-pending-v1";
const id = z.string().regex(/^[a-f0-9]{64}$/);

export async function saveRecoveryPoint(directory: string, set: string) {
  const output = await runBackupTool(
    "Creating recovery point",
    "restic",
    [
      "backup",
      "--json",
      "--host",
      set,
      "--tag",
      pendingTag,
      "database.dump.age",
      "manifest.json",
      "uploads",
    ],
    { cwd: directory },
  );
  // A partial restic backup can create a snapshot even when it exits
  // unsuccessfully. Only a successful exit can reach this promotion.
  const summary = z
    .object({
      message_type: z.literal("summary"),
      snapshot_id: id,
    })
    .parse(JSON.parse(output.trim().split("\n").at(-1) ?? ""));
  const tagged = await runBackupTool(
    "Marking recovery point complete",
    "restic",
    ["tag", "--add", completeTag, "--remove", pendingTag, summary.snapshot_id],
  ).then(
    () => true,
    () => false,
  );
  // Tagging writes the new snapshot before removing the old metadata. A
  // nonzero exit can still mean publication succeeded, but only for this ID.
  const snapshots = await completedSnapshots(set);
  const published = snapshots.find(
    ({ original }) => original === summary.snapshot_id,
  );
  if (!published)
    throw new Error("Restic did not mark the new recovery point complete");
  if (!tagged) log.warn("backup published but pending snapshot cleanup failed");
  return published.id;
}

async function completedSnapshots(set: string) {
  const output = await runBackupTool(
    "Finding completed recovery points",
    "restic",
    ["snapshots", "--json", "--host", set, "--tag", completeTag],
  );
  return z
    .array(z.object({ id, time: z.string(), original: id.nullish() }))
    .parse(JSON.parse(output));
}

export async function findRecoveryPoint(set: string, requested?: string) {
  // Explicit IDs bypass restic's restore filters, so resolve allowed IDs here.
  const snapshots = await completedSnapshots(set);
  const snapshot = requested
    ? snapshots.find((snapshot) => snapshot.id === requested)
    : snapshots.sort((a, b) => Date.parse(b.time) - Date.parse(a.time))[0];
  if (!snapshot)
    throw new Error("No matching completed OpenTab recovery point");
  return snapshot.id;
}

export async function pruneRecoveryPoints(set: string, dryRun = false) {
  return runBackupTool("Applying recovery retention", "restic", [
    "forget",
    "--host",
    set,
    "--tag",
    completeTag,
    "--group-by",
    "host",
    "--keep-daily",
    "30",
    "--keep-monthly",
    "12",
    "--keep-yearly",
    "7",
    "--prune",
    ...(dryRun ? ["--dry-run"] : []),
  ]);
}
