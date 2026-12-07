// Run by worker-boot.test.ts in a real tsx process: imports what the worker
// loads, so a module that throws outside Next.js (`server-only`) shows up.
import "@/lib/jobs/queues";
import "@/lib/jobs/processors/cleanup-temp-files";
import "@/lib/jobs/processors/delete-expense-files";
import "@/lib/jobs/processors/backup";
import "@/lib/jobs/processors/fx-prewarm-rates";
import "@/lib/jobs/processors/fx-prune-cache";
import "@/lib/jobs/processors/build-accountant-package";
import "@/lib/jobs/processors/expire-packages";
import "@/lib/jobs/processors/document-fetch";
import "@/lib/mailbox";

console.log("worker-imports-ok");
