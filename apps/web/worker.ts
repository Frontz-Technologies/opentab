// Worker entrypoint — run as a separate Node process via
// `pnpm --filter @opentab/web worker` (dev) or in the docker-compose
// worker service (prod).

import { config } from "dotenv";
config({ path: ".env.local" });
config(); // .env

import { Worker } from "bullmq";
import {
  defineOrgJob,
  defineSystemJob,
  orgPayloadSchema,
} from "./lib/jobs/define-job";
import { QUEUE, type QueueName } from "./lib/jobs/types";
import {
  getRedisConnection,
  getRegisteredQueues,
  limitDocumentFetchConcurrency,
  limitIntegrationSyncConcurrency,
  runAsWorker,
} from "./lib/jobs/queues";
import { SCHEDULES, syncSchedules } from "./lib/jobs/schedules";
import { flushRemote } from "./lib/logging";
import { reconcileIntegrationSchedulers } from "./lib/worker/integration-schedulers";
import { processOutboxDrain } from "./lib/worker/outbox-drain";
import { processIntegrationReconcile } from "./lib/worker/integration-reconcile";
import {
  integrationSyncPayloadSchema,
  processIntegrationSync,
} from "./lib/worker/integration-sync";
import { processCleanupTempFiles } from "./lib/worker/cleanup-temp-files";
import { processExpirePackages } from "./lib/worker/expire-packages";
import { processPurgeIdempotencyKeys } from "./lib/worker/purge-idempotency-keys";
import { processPurgeProposals } from "./lib/worker/purge-proposals";
import { runAllSteps } from "./lib/jobs/run-steps";
import { processDeleteStoredFiles } from "./lib/worker/delete-stored-files";
import { processSweepFiles } from "./lib/worker/sweep-files";
import { processDocumentFetch } from "./lib/worker/document-fetch";
import { processBackup } from "./lib/worker/backup";
import {
  processSendDocument,
  sendDocumentPayloadSchema,
} from "./lib/worker/send-document";
import { processSourceRecord } from "./lib/worker/process-source-record";
import { processMailboxPoll, processMailboxTick } from "./lib/mailbox";
import { processFxPrewarmRates } from "./lib/worker/fx-prewarm-rates";
import { processFxPruneCache } from "./lib/worker/fx-prune-cache";
import { processBuildAccountantPackage } from "./lib/worker/build-accountant-package";
import { createLogger } from "./lib/logging/logger";
import { assertOutboundConfig } from "./lib/net-safety";
import { assertAiUsageConfig } from "./lib/ai-usage";
import { getDeploymentAiModels } from "./lib/ai/features";
import * as Sentry from "@sentry/nextjs";
import { sentryInitOptions } from "./lib/sentry";

const log = createLogger("worker");

// Sentry first, so a crash in the checks below is reported too.
if (process.env.SENTRY_DSN) Sentry.init(sentryInitOptions("worker"));

// The worker waits for Redis instead of failing fast: queues use the patient
// connection and have no deadline. Must come before any queue is created.
runAsWorker();

// Refuse to start on a bad AI price list or budget, before any job can run.
assertAiUsageConfig(getDeploymentAiModels());

// Refuse to start on a bad outbound setting, before any job can run.
for (const line of assertOutboundConfig()) log.info(`outbound ${line}`);

/**
 * The combined backup runner owns the backup queue alone; a worker with
 * BACKUP_MODE=disabled leaves that queue to it.
 */
async function registerSchedules(mode: string, backupEnabled: boolean) {
  const owns = (queue: QueueName) => {
    if (mode === "combined") return queue === QUEUE.BACKUP;
    return mode !== "disabled" || queue !== QUEUE.BACKUP;
  };
  if (!backupEnabled) {
    log.info("skipping backup registration — disabled or no age recipient");
  }
  const schedules = SCHEDULES.filter(
    (s) => owns(s.queue) && (s.queue !== QUEUE.BACKUP || backupEnabled),
  );
  const { removed } = await syncSchedules(schedules, owns);
  for (const id of removed) log.info(`removed schedule ${id}`);
  for (const s of schedules) log.info(`registered schedule ${s.id}`);
}

async function main() {
  log.info("worker starting", {
    redisUrl: process.env.REDIS_URL ? "set" : "MISSING",
  });

  const mode = process.env.BACKUP_MODE || "database";
  if (!["database", "combined", "disabled"].includes(mode)) {
    throw new Error("BACKUP_MODE must be database, combined, or disabled");
  }
  const backupOnly = mode === "combined";
  const backupEnabled =
    mode !== "disabled" && Boolean(process.env.BACKUP_AGE_PUBLIC_KEY);
  if (backupOnly && !backupEnabled) {
    throw new Error(
      "The combined backup worker requires BACKUP_AGE_PUBLIC_KEY",
    );
  }
  await registerSchedules(mode, backupEnabled);

  const workers: Worker[] = backupOnly
    ? []
    : [
        new Worker(
          QUEUE.CLEANUP_TEMP_FILES,
          defineSystemJob(
            QUEUE.CLEANUP_TEMP_FILES,
            ({ job, system, forEachOrg }) =>
              // Each step runs even if another fails; the first error is
              // rethrown so BullMQ still shows the job as failed.
              runAllSteps([
                () => processCleanupTempFiles(job.data),
                () => processExpirePackages({ system, forEachOrg }),
                () => processPurgeIdempotencyKeys(system),
                () => processPurgeProposals(system),
              ]),
          ),
          { connection: getRedisConnection() },
        ),
        new Worker(
          QUEUE.DELETE_STORED_FILES,
          defineOrgJob(
            QUEUE.DELETE_STORED_FILES,
            orgPayloadSchema,
            async (data, { job }) =>
              processDeleteStoredFiles(data, {
                jobId: job.id,
                finalAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
              }),
          ),
          { connection: getRedisConnection() },
        ),
        new Worker(
          QUEUE.SWEEP_FILES,
          defineSystemJob(QUEUE.SWEEP_FILES, processSweepFiles),
          { connection: getRedisConnection() },
        ),
        new Worker(
          QUEUE.FX_PREWARM_RATES,
          defineSystemJob(QUEUE.FX_PREWARM_RATES, () =>
            processFxPrewarmRates(),
          ),
          {
            connection: getRedisConnection(),
          },
        ),
        new Worker(
          QUEUE.FX_PRUNE_CACHE,
          defineSystemJob(QUEUE.FX_PRUNE_CACHE, ({ job }) =>
            processFxPruneCache(job.data),
          ),
          { connection: getRedisConnection() },
        ),
        new Worker(
          QUEUE.INTEGRATION_SYNC,
          defineOrgJob(
            QUEUE.INTEGRATION_SYNC,
            integrationSyncPayloadSchema,
            processIntegrationSync,
          ),
          { connection: getRedisConnection(), lockDuration: 60_000 },
        ),
        new Worker(
          QUEUE.INTEGRATION_RECONCILE,
          defineSystemJob(QUEUE.INTEGRATION_RECONCILE, async () =>
            processIntegrationReconcile(),
          ),
          { connection: getRedisConnection() },
        ),
        // A send reaches an outside service: two at a time, and a long lock so a
        // slow answer is not taken for a stalled job and run twice.
        new Worker(
          QUEUE.SEND_DOCUMENT,
          defineOrgJob(
            QUEUE.SEND_DOCUMENT,
            sendDocumentPayloadSchema,
            processSendDocument,
          ),
          {
            connection: getRedisConnection(),
            concurrency: 2,
            lockDuration: 120_000,
          },
        ),
        new Worker(
          QUEUE.OUTBOX_DRAIN,
          defineSystemJob(QUEUE.OUTBOX_DRAIN, async () => processOutboxDrain()),
          { connection: getRedisConnection() },
        ),
        new Worker(
          QUEUE.MAILBOX_POLL_TICK,
          defineSystemJob(QUEUE.MAILBOX_POLL_TICK, (ctx) =>
            processMailboxTick(ctx),
          ),
          { connection: getRedisConnection() },
        ),
        // Three mailboxes at once, so one slow or broken mailbox does not
        // hold up the others. A mailbox is never polled twice at once: the
        // queue drops a second add, and the cursor save refuses a rival run.
        new Worker(
          QUEUE.MAILBOX_POLL,
          defineOrgJob(
            QUEUE.MAILBOX_POLL,
            orgPayloadSchema,
            async (data, { inOrg }) => processMailboxPoll(data, inOrg),
          ),
          { connection: getRedisConnection(), concurrency: 3 },
        ),
        // Reads mail files with AI: two at a time and ten a minute, so a mail
        // flood cannot run up the provider bill.
        new Worker(
          QUEUE.PROCESS_SOURCE_RECORD,
          defineOrgJob(
            QUEUE.PROCESS_SOURCE_RECORD,
            orgPayloadSchema,
            async (data, { job, inOrg }) =>
              processSourceRecord(data, {
                inOrg,
                finalAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
              }),
          ),
          {
            connection: getRedisConnection(),
            concurrency: 2,
            limiter: { max: 10, duration: 60_000 },
            lockDuration: 120_000,
          },
        ),
        new Worker(
          QUEUE.DOCUMENT_FETCH,
          defineSystemJob(QUEUE.DOCUMENT_FETCH, processDocumentFetch),
          { connection: getRedisConnection(), lockDuration: 60_000 },
        ),
        new Worker(
          QUEUE.BUILD_ACCOUNTANT_PACKAGE,
          defineOrgJob(
            QUEUE.BUILD_ACCOUNTANT_PACKAGE,
            orgPayloadSchema,
            async (data, { job }) =>
              processBuildAccountantPackage(data, {
                finalAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
              }),
          ),
          { connection: getRedisConnection(), concurrency: 1 },
        ),
      ];
  if (!backupOnly) {
    // One sync at a time across all worker processes, then make the
    // schedulers match the credentials. Redis trouble here must not keep the
    // other queues from starting.
    try {
      await limitIntegrationSyncConcurrency();
      await limitDocumentFetchConcurrency();
      const r = await reconcileIntegrationSchedulers({ refresh: true });
      log.info("reconciled integration schedulers", r);
    } catch (err) {
      log.error("integration scheduler setup failed", {
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (backupEnabled) {
    workers.push(
      new Worker(
        QUEUE.BACKUP,
        defineSystemJob(QUEUE.BACKUP, ({ job }) => processBackup(job)),
        { connection: getRedisConnection() },
      ),
    );
  }

  for (const w of workers) {
    w.on("completed", (job) => {
      log.info("job completed", {
        queue: w.name,
        jobId: job.id,
        attempts: job.attemptsMade,
        durationMs: job.processedOn ? Date.now() - job.processedOn : 0,
      });
    });
    w.on("failed", (job, err) => {
      log.error("job failed", {
        queue: w.name,
        jobId: job?.id,
        attempts: job?.attemptsMade,
        errorMessage: err.message,
      });
    });
  }

  log.info("worker ready", { queues: workers.map((w) => w.name) });

  const shutdown = async () => {
    log.info("worker shutting down");
    for (const w of workers) await w.close();
    for (const q of getRegisteredQueues()) await q.close();
    await flushRemote();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch(async (err) => {
  log.error("worker fatal", {
    errorMessage: err instanceof Error ? err.message : String(err),
  });
  await flushRemote();
  process.exit(1);
});
