/**
 * Runs every step in order, also after one fails, then rethrows the first error so the
 * queue still shows the job as failed.
 */
export async function runAllSteps(
  steps: Array<() => Promise<unknown>>,
): Promise<void> {
  let firstError: unknown;
  let failed = false;
  for (const step of steps) {
    try {
      await step();
    } catch (err) {
      if (!failed) firstError = err;
      failed = true;
    }
  }
  if (failed) throw firstError;
}
