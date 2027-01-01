// Run by worker-boot.repo.test.ts in a real tsx process: imports what the worker
// loads, so a module that throws outside Next.js (`server-only`) shows up.
import { hashInput } from "@/lib/capabilities";
import "@/lib/jobs/queues";
import "@/lib/worker/backup";
import "@/lib/worker/build-accountant-package";
import "@/lib/worker/cleanup-temp-files";
import "@/lib/worker/delete-stored-files";
import "@/lib/worker/document-fetch";
import "@/lib/worker/expire-packages";
import "@/lib/worker/fx-prewarm-rates";
import "@/lib/worker/fx-prune-cache";
import "@/lib/worker/integration-reconcile";
import "@/lib/worker/integration-schedulers";
import "@/lib/worker/integration-sync";
import "@/lib/worker/outbox-drain";
import "@/lib/worker/process-source-record";
import "@/lib/worker/purge-idempotency-keys";
import "@/lib/worker/purge-proposals";
import "@/lib/worker/send-document";
import "@/lib/worker/sweep-files";
import "@/lib/mailbox";

// A command hashes its input, so the worker needs no secret of web's for it.
hashInput({});
// A moment, so a rejection left by an import still ends the process.
setTimeout(() => console.log("worker-imports-ok"), 1000);
