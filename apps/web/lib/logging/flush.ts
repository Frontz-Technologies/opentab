import { sentryReady } from "./sentry-ready";

/**
 * Sends pending log lines and issues before exit. Waits at most
 * `timeoutMs + 250` ms, so a down or hanging sink cannot hold up shutdown.
 * Never throws; true when the SDK reports everything sent.
 */
export async function flushRemote(timeoutMs = 2000): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs + 250);
  });
  try {
    const send = sentryReady().then(async (Sentry) =>
      Sentry ? await Sentry.flush(timeoutMs) : false,
    );
    // Backstop: Sentry.flush can wait timeoutMs twice (client queue, then transport).
    return await Promise.race([send, timeout]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
