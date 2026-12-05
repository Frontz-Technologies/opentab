import { recoverBackup } from "../lib/jobs/backup/recovery";
import { pruneRecoveryPoints } from "../lib/jobs/backup/repository";
import { backupSet } from "../lib/jobs/backup/tools";

async function main() {
  const [command, snapshot, ...extra] = process.argv.slice(2);
  if (command === "retention-preview" && !snapshot) {
    process.stdout.write(await pruneRecoveryPoints(backupSet(), true));
    return;
  }
  if (
    !["restore", "drill"].includes(command) ||
    extra.length ||
    (snapshot && !/^[a-f0-9]{64}$/.test(snapshot))
  ) {
    throw new Error(
      "Usage: backup-recovery.ts restore|drill [snapshot-id], or retention-preview",
    );
  }
  const result = await recoverBackup({ drill: command === "drill", snapshot });
  process.stdout.write(
    `${command} passed: ${result.snapshot} (${result.files} attachments)\n`,
  );
}

main().catch((error: unknown) => {
  process.stderr.write(
    `Backup recovery failed: ${error instanceof Error ? error.message : "unknown error"}\n`,
  );
  process.exitCode = 1;
});
