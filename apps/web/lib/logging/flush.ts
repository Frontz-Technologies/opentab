// Bounded flush: cap the wait so process exit/shutdown cannot hang on an unreachable log sink.
// Resolves true only if Sentry reports the queue drained within the budget; never throws.
export async function flushRemote(timeoutMs = 2000): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const Sentry = await import("@sentry/nextjs");
    return await Promise.race([
      Sentry.flush(timeoutMs),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs + 250);
      }),
    ]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
