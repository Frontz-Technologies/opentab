// Run by worker-boot.repo.test.ts in a real tsx process: imports what the worker
// loads, so a module that throws outside Next.js (`server-only`) shows up.
import "@/lib/jobs/queues";
import "@/lib/jobs/processors/cleanup-temp-files";
import "@/lib/jobs/processors/delete-stored-files";
import "@/lib/jobs/processors/sweep-files";
import "@/lib/jobs/processors/backup";
import "@/lib/jobs/processors/fx-prewarm-rates";
import "@/lib/jobs/processors/fx-prune-cache";
import "@/lib/mailbox";

console.log("worker-imports-ok");
