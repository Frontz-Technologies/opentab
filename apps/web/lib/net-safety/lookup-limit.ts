export type LookupLimiter = <T>(
  key: string,
  work: () => Promise<T>,
  signal?: AbortSignal,
) => Promise<T>;

interface Job {
  key: string;
  start: () => Promise<unknown>;
}

/** The error of a name lookup that took too long; callers match its code. */
export function lookupTimeout(): Error {
  return Object.assign(new Error("DNS lookup timed out"), {
    code: "ETIMEDOUT",
  });
}

const MAX_WAIT_SLOTS = 6;
const WAIT_MS = 8_000;

/**
 * Limits from the libuv thread pool size (`UV_THREADPOOL_SIZE`, read the way
 * libuv reads it: unset is 4, zero or text is 1, at most 1024). libuv runs
 * name lookups in at most half the threads; we use all but two of those slots,
 * up to six, and give one key two of them (one when the total is under four).
 */
export function lookupLimits(env: string | undefined): {
  total: number;
  perKey: number;
} {
  const parsed = env === undefined ? 4 : parseInt(env, 10) || 1;
  // A negative number wraps to the maximum in libuv's unsigned count.
  const threads = parsed < 0 ? 1024 : Math.min(parsed, 1024);
  const slots = Math.floor((threads + 1) / 2);
  const total = Math.max(1, Math.min(MAX_WAIT_SLOTS, slots - 2));
  return { total, perKey: total >= 4 ? 2 : 1 };
}

/**
 * Runs `work` for at most `total` callers at once and `perKey` per key; the
 * rest wait in order, and a queued caller whose key is at its share is passed
 * over. A caller that has not finished after `waitMs` (queue time included)
 * gets an error with code ETIMEDOUT. A caller that timed out in the queue is
 * never started; one that timed out while running keeps its slot until `work`
 * ends, so the thread pool is never over-committed. The same holds when the
 * caller's `signal` aborts: the caller gets the signal's reason at once.
 */
export function createLookupLimiter({
  total,
  perKey,
  waitMs,
}: {
  total: number;
  perKey: number;
  waitMs: number;
}): LookupLimiter {
  let running = 0;
  const byKey = new Map<string, number>();
  const queue: Job[] = [];

  function release(key: string): void {
    running--;
    const left = (byKey.get(key) ?? 1) - 1;
    if (left > 0) byKey.set(key, left);
    else byKey.delete(key);
    pump();
  }

  function pump(): void {
    for (let i = 0; i < queue.length && running < total;) {
      const job = queue[i];
      const used = byKey.get(job.key) ?? 0;
      if (used >= perKey) {
        i++;
        continue;
      }
      queue.splice(i, 1);
      running++;
      byKey.set(job.key, used + 1);
      const done = () => release(job.key);
      job.start().then(done, done);
    }
  }

  return <T>(
    key: string,
    work: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const leave = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        const at = queue.indexOf(job);
        if (at >= 0) queue.splice(at, 1);
      };
      const onAbort = () => {
        leave();
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        leave();
        reject(lookupTimeout());
      }, waitMs);
      const job: Job = {
        key,
        start: () => {
          const run = Promise.resolve().then(work);
          run.then(
            (value) => {
              leave();
              resolve(value);
            },
            (err: unknown) => {
              leave();
              reject(err);
            },
          );
          return run;
        },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      queue.push(job);
      pump();
    });
}

const LIMITER_KEY = Symbol.for("opentab.net-safety.lookup-limiter");

type WithLimiter = { [LIMITER_KEY]?: LookupLimiter };

/**
 * The one limiter of this process. It sits on `globalThis` because a
 * bundler can load this module more than once.
 */
export function sharedLookupLimiter(): LookupLimiter {
  const holder = globalThis as WithLimiter;
  holder[LIMITER_KEY] ??= createLookupLimiter({
    ...lookupLimits(process.env.UV_THREADPOOL_SIZE),
    waitMs: WAIT_MS,
  });
  return holder[LIMITER_KEY];
}
