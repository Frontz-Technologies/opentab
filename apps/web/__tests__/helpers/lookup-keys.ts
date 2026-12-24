const LIMITER_KEY = Symbol.for("opentab.net-safety.lookup-limiter");

/**
 * Swaps the shared lookup limiter for one that runs every lookup at once and
 * notes its key. Returns the notes, filled as lookups start.
 */
export function recordLookupKeys(): string[] {
  const keys: string[] = [];
  (globalThis as Record<symbol, unknown>)[LIMITER_KEY] = (
    key: string,
    work: () => Promise<unknown>,
  ) => {
    keys.push(key);
    return work();
  };
  return keys;
}

/** Puts the real limiter back; it is made again on first use. */
export function forgetLookupKeys(): void {
  delete (globalThis as Record<symbol, unknown>)[LIMITER_KEY];
}
