/** Longest an action waits for the job queue before it gives up (ms). */
export const ENQUEUE_DEADLINE_MS = 3000;

/** Thrown when the job queue cannot be reached in time. Actions catch it. */
export class QueueUnavailableError extends Error {
  constructor(message = "Job queue is unavailable", options?: ErrorOptions) {
    super(message, options);
    this.name = "QueueUnavailableError";
  }
}

/**
 * Races `promise` against a timer that rejects with `QueueUnavailableError`
 * after `ms`. The timer is always cleared. A no-op catch on `promise` keeps a
 * late rejection (after the deadline won) from being unhandled.
 */
export function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new QueueUnavailableError()), ms);
  });
  promise.catch(() => {});
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
