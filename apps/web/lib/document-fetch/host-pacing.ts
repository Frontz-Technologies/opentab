const DEFAULT_SPACING_MS = 2000;
const BREAKER_AFTER = 3;

/**
 * Keeps requests to one provider host polite for the length of a sweep: at
 * least `spacingMs` between two requests, and after three transient failures
 * in a row the host is skipped for the rest of the sweep. The sweep runs one
 * at a time, so an in-process map is exact.
 */
export class HostPacer {
  private last = new Map<string, number>();
  private failures = new Map<string, number>();

  constructor(
    private spacingMs = DEFAULT_SPACING_MS,
    private sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
    private clock: () => number = Date.now,
  ) {}

  /** Resolves when a request to `host` may start, and notes the start. */
  async wait(host: string): Promise<void> {
    const previous = this.last.get(host);
    if (previous !== undefined) {
      const gap = this.spacingMs - (this.clock() - previous);
      if (gap > 0) await this.sleep(gap);
    }
    this.last.set(host, this.clock());
  }

  /** A transient failure counts toward the breaker; any other answer resets it. */
  record(host: string, transientFailure: boolean): void {
    this.failures.set(
      host,
      transientFailure ? (this.failures.get(host) ?? 0) + 1 : 0,
    );
  }

  tripped(host: string): boolean {
    return (this.failures.get(host) ?? 0) >= BREAKER_AFTER;
  }
}
