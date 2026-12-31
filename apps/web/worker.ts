// Worker entrypoint — run as a separate Node process via
// `pnpm --filter @opentab/web worker` (dev) or in the docker-compose
// worker service (prod). Connects to Redis, registers the repeatable
// jobs (cleanup, backup, fx-prewarm, fx-prune) idempotently, and
// processes the queue workers.

import { config } from "dotenv";
config({ path: ".env.local" });
config(); // .env

import { Worker, Queue } from "bullmq";
import {
  defineOrgJob,
  defineSystemJob,
  orgPayloadSchema,
} from "./lib/jobs/define-job";
import { QUEUE } from "./lib/jobs/types";
import {
  getRedisConnection,
  getRegisteredQueues,
  limitDocumentFetchConcurrency,
  limitIntegrationSyncConcurrency,
  runAsWorker,
  scheduleMailboxTick,
  scheduleIntegrationReconcile,
  scheduleOutboxDrain,
} from "./lib/jobs/queues";
import { SCHEDULER_JOB_IDS, flushRemote } from "./lib/logging";
import { reconcileIntegrationSchedulers } from "./lib/jobs/integration-schedulers";
import { processOutboxDrain } from "./lib/jobs/processors/outbox-drain";
import { processIntegrationReconcile } from "./lib/jobs/processors/integration-reconcile";
import {
  integrationSyncPayloadSchema,
  processIntegrationSync,
} from "./lib/jobs/processors/integration-sync";
import { processCleanupTempFiles } from "./lib/jobs/processors/cleanup-temp-files";
import { processExpirePackages } from "./lib/jobs/processors/expire-packages";
import { processPurgeIdempotencyKeys } from "./lib/jobs/processors/purge-idempotency-keys";
import { processPurgeProposals } from "./lib/jobs/processors/purge-proposals";
import { runAllSteps } from "./lib/jobs/run-steps";
import { processDeleteStoredFiles } from "./lib/jobs/processors/delete-stored-files";
import { processSweepFiles } from "./lib/jobs/processors/sweep-files";
import { processDocumentFetch } from "./lib/jobs/processors/document-fetch";
import { processBackup } from "./lib/jobs/processors/backup";
import {
  processSendDocument,
  sendDocumentPayloadSchema,
} from "./lib/jobs/processors/send-document";
import { processSourceRecord } from "./lib/jobs/processors/process-source-record";
import { processMailboxPoll, processMailboxTick } from "./lib/mailbox";
import { processFxPrewarmRates } from "./lib/jobs/processors/fx-prewarm-rates";
import { processFxPruneCache } from "./lib/jobs/processors/fx-prune-cache";
import { processBuildAccountantPackage } from "./lib/jobs/processors/build-accountant-package";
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

async function registerRepeatables(
  backupEnabled: boolean,
  backupOnly: boolean,
) {
  // Keep the existing job identity when moving consumption to a dedicated
  // runner. Registering from that runner does not create a second schedule.
  if (backupEnabled) {
    const backup = new Queue(QUEUE.BACKUP, {
      connection: getRedisConnection(),
    });
    try {
      await backup.add(
        "nightly",
        {},
        {
          repeat: { pattern: "0 0 * * *" },
          jobId: SCHEDULER_JOB_IDS[0],
        },
      );
    } finally {
      await backup.close();
    }
    log.info("registered repeatable backup (nightly 00:00 UTC)");
  } else {
    log.info("skipping backup registration — disabled or no age recipient");
  }
  if (backupOnly) return;

  // Touch the queue so we can schedule the repeatable on it. The
  // deterministic jobId means re-registering on each worker boot is
  // a no-op in BullMQ — the existing repeatable is reused.
  const cleanup = new Queue(QUEUE.CLEANUP_TEMP_FILES, {
    connection: getRedisConnection(),
  });
  await cleanup.add(
    QUEUE.CLEANUP_TEMP_FILES,
    { ageHours: 24 },
    {
      repeat: { every: 24 * 60 * 60 * 1000 }, // 24h
      jobId: SCHEDULER_JOB_IDS[1],
    },
  );
  log.info("registered repeatable cleanup-temp-files (every 24h)");

  const fxPrewarm = new Queue(QUEUE.FX_PREWARM_RATES, {
    connection: getRedisConnection(),
  });
  await fxPrewarm.add(
    QUEUE.FX_PREWARM_RATES,
    {},
    {
      repeat: { pattern: "0 17 * * *", tz: "UTC" }, // 17:00 UTC ≈ 19:00 CET — after ECB ~16:00 CET publish
      jobId: SCHEDULER_JOB_IDS[2],
      attempts: 3,
      backoff: { type: "exponential", delay: 60_000 },
    },
  );
  log.info("registered repeatable fx-prewarm-rates (daily 17:00 UTC)");

  const fxPrune = new Queue(QUEUE.FX_PRUNE_CACHE, {
    connection: getRedisConnection(),
  });
  await fxPrune.add(
    QUEUE.FX_PRUNE_CACHE,
    { olderThanDays: 90 },
    {
      repeat: { pattern: "0 3 * * 0", tz: "UTC" }, // Sundays 03:00 UTC
      jobId: SCHEDULER_JOB_IDS[3],
      attempts: 3,
      backoff: { type: "exponential", delay: 60_000 },
    },
  );
  log.info("registered repeatable fx-prune-cache (Sundays 03:00 UTC)");

  // One tick for every mailbox: it queues the polls that are due.
  await scheduleMailboxTick();
  log.info("registered repeatable mailbox-poll-tick (every 10 minutes)");

  await scheduleIntegrationReconcile();
  log.info("registered repeatable integration-reconcile (every 15 minutes)");

  // The only way saved outbox rows (stored file cleanup) reach the queue.
  await scheduleOutboxDrain();
  log.info("registered repeatable outbox-drain (every minute)");

  const documentFetch = new Queue(QUEUE.DOCUMENT_FETCH, {
    connection: getRedisConnection(),
  });
  await documentFetch.add(
    QUEUE.DOCUMENT_FETCH,
    {},
    {
      repeat: { every: 5 * 60 * 1000 },
      jobId: SCHEDULER_JOB_IDS[4],
      attempts: 1,
      removeOnComplete: { age: 60 * 60, count: 20 },
      removeOnFail: { age: 24 * 60 * 60, count: 50 },
    },
  );
  log.info("registered repeatable document-fetch (every 5 minutes)");

  const sweepFiles = new Queue(QUEUE.SWEEP_FILES, {
    connection: getRedisConnection(),
  });
  await sweepFiles.add(
    QUEUE.SWEEP_FILES,
    {},
    {
      repeat: { pattern: "0 2 * * *", tz: "UTC" }, // after the nightly backup
      jobId: SCHEDULER_JOB_IDS[5],
    },
  );
  log.info("registered repeatable sweep-files (daily 02:00 UTC)");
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
  await registerRepeatables(backupEnabled, backupOnly);

  const workers: Worker[] = backupOnly
    ? []
    : [
        new Worker(
          QUEUE.CLEANUP_TEMP_FILES,
          defineSystemJob(QUEUE.CLEANUP_TEMP_FILES, ({ job, system }) =>
            // Each step runs even if another fails; the first error is
            // rethrown so BullMQ still shows the job as failed.
            runAllSteps([
              () => processCleanupTempFiles(job.data),
              () => processExpirePackages(),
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
          defineOrgJob(QUEUE.MAILBOX_POLL, orgPayloadSchema, async (data) =>
            processMailboxPoll(data),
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
            async (data, { job }) =>
              processSourceRecord(data, {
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
          defineSystemJob(QUEUE.DOCUMENT_FETCH, async () =>
            processDocumentFetch(),
          ),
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
