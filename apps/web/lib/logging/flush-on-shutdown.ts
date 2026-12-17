import { flushRemote } from "./flush";

/**
 * SIGTERM step. Next's own handler finishes in-flight requests and then calls
 * process.exit(0). Delay that one exit until pending log lines are sent
 * (bounded by flushRemote, about 2.25 s). The override restores itself.
 */
export function deferExitUntilFlushed(): void {
  const exit = process.exit;
  process.exit = ((code?: Parameters<typeof process.exit>[0]) => {
    process.exit = exit;
    void flushRemote().finally(() => exit.call(process, code));
    return undefined as never;
  }) as typeof process.exit;
}

/** Nodejs runtime only. Skipped when NEXT_MANUAL_SIG_HANDLE is set: Next registers no handler then, and our listener would keep the process alive. */
export function flushOnShutdown(): void {
  if (process.env.NEXT_MANUAL_SIG_HANDLE) return;
  process.once("SIGTERM", deferExitUntilFlushed);
}
