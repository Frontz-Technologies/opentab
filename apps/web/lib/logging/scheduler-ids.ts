// Job ids of the schedulers worker.ts registers; the redactor keeps them.
export const SCHEDULER_JOB_IDS: readonly string[] = [
  "nightly-backup",
  "cleanup-temp-files-daily",
  "fx-prewarm-rates-daily",
  "fx-prune-cache-weekly",
  "document-fetch-sweep",
  "sweep-files-daily",
];
