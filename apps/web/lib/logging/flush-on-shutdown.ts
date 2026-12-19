import { flushRemote } from "./flush";

/**
 * Delays Next's SIGTERM exit until pending log lines flush, bounded by
 * flushRemote (~2.25 s). The override restores itself.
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
