import { createLogger } from "@/lib/logging";

const log = createLogger("job:run-steps");

/**
 * Runs every step in order, also after one fails, and logs each failure (step numbers
 * start at 1). Rethrows the first error so the queue still shows the job as failed.
 */
export async function runAllSteps(
  steps: Array<() => Promise<unknown>>,
): Promise<void> {
  let firstError: unknown;
  let failed = false;
  for (const [i, step] of steps.entries()) {
    try {
      await step();
    } catch (err) {
      log.error("job step failed", {
        step: i + 1,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      if (!failed) firstError = err;
      failed = true;
    }
  }
  if (failed) throw firstError;
}
