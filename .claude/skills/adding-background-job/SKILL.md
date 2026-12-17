---
name: adding-background-job
description: Guides adding or changing a BullMQ background job in OpenTab - queue name, payload type, processor, worker registration, enqueue call, retries, repeatable (cron) jobs, tests and local debugging. Use when the user says background job, queue, worker, enqueue, retry, cron, scheduled task, Redis, or wants to move slow work out of a server action.
---

# Adding a background job

## When a job fits

- Use a job for slow or flaky external calls (Gotenberg PDF, OpenRouter AI, tax authority APIs), cleanup and scheduled work. Keep work inline when the user needs the result in the same response.
- Issue #217 tracks moving more sync operations to jobs. Work that must stay consistent with a DB write goes through `enqueueInTx(tx, orgId, queue, payload)` in the caller's transaction (`apps/web/lib/jobs/outbox.ts`): `enqueue` is not transactional with the DB. Never swallow an enqueue failure and rely on a sweep.

## Steps

1. Add the queue name to `QUEUE` and its payload to `JobPayloadMap` in `apps/web/lib/jobs/types.ts`. A typo is then a compile error and `enqueue` is typed.
2. Write the processor in `apps/web/lib/jobs/processors/<name>.ts` as `process<Name>(rawPayload: unknown)`. Parse the payload with zod first and reject bad values (see `delete-expense-files.ts`, which blocks path traversal, and `cleanup-temp-files.ts`). Log with `createLogger("job:<name>")`. Throw to trigger a retry.
3. Add a `new Worker(QUEUE.X, ...)` to the `workers` array in `apps/web/worker.ts`. Without it the job sits in Redis and never runs. The shared `completed` and `failed` listeners there do the logging.
4. Enqueue with `enqueue(QUEUE.X, payload)` from `@/lib/jobs`. In the web app every call has a 3 s deadline (`ENQUEUE_DEADLINE_MS`) and throws `QueueUnavailableError` when Redis cannot be reached: callers catch it and return a translated error (see `apps/web/app/(app)/settings/integrations/mydata/sync-actions.ts`). Work that must not be lost when Redis is down goes through `enqueueInTx` in the same transaction as the change; the `outbox-drain` job delivers it (row id is the job id, 10 tries, then `failed_at` is set). `enqueue` alone is not durable. To find dead rows run `SELECT id, queue, last_error FROM job_outbox WHERE failed_at IS NOT NULL;` and to retry one run `UPDATE job_outbox SET failed_at = NULL, attempts = 0, next_attempt_at = now() WHERE id = '<id>';`. The worker process calls `runAsWorker()` first: its calls wait for Redis and have no deadline.
5. For scheduled work, add a `queue.add(..., { repeat: { every: <ms> }, jobId: "<stable-id>" })` (or `repeat: { pattern: "<cron>" }`, as backup and the fx jobs do) to `registerRepeatables()` in `apps/web/worker.ts`. The stable `jobId` makes re-registering on every worker boot a no-op. Gate optional jobs on an env var in both places, as backup does with `BACKUP_AGE_PUBLIC_KEY`.

## Retries and idempotency

- Defaults in `apps/web/lib/jobs/queues.ts`: 3 attempts, exponential backoff from 5s, and capped retention of finished jobs. Override through the third argument of `enqueue`, or in the repeatable options (the fx jobs use a 60s backoff).
- A job can run more than once. Make the processor safe to repeat. Keep payloads to ids and paths, not documents.

## Env

- `REDIS_URL` is required: `getRedisConnection()` throws without it. A new env var read by the app or worker must also go in `globalPassThroughEnv` in `turbo.json`, or `pnpm dev` hides it.

## Testing

- Unit test the processor directly with its dependencies mocked, including an invalid payload: `apps/web/__tests__/jobs/processors/delete-expense-files.test.ts`.
- Enqueue wiring mocks `bullmq` and `ioredis`: `apps/web/__tests__/jobs/queues.test.ts`.
- Add an e2e spec only for a user-visible effect, and assert the visible result with a timeout of about 10s: `e2e/13-job-queue.spec.ts`. The worker must be running.

## Seeing it run

- `pnpm dev` at the repo root starts the worker next to the app. Check the worker output for `job completed` and `job failed` with queue, job id and attempts.
- With `ENABLE_QUEUE_DASHBOARD=true`, an owner or admin can open `/admin/queues`. It is a plain status page with job counts, not the full Bull Board UI, and it lists only queues the Next.js process has enqueued to since it started. Signed-in users who are not owner or admin get a 404; signed-out users are redirected to the login page.

## Pitfalls

- A missing Worker in `worker.ts` gives no error: jobs just stay waiting.
- The worker is a separate process. Check its log, not the app log.
- The backup queue has a worker only when `BACKUP_AGE_PUBLIC_KEY` is set.
- Redis values reach the processor unchecked, so validate the payload there.
