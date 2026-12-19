const BLOCKED_SCHEMES = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
  "about:",
]);

/**
 * Validates a server-provided OAuth redirect before the browser goes there. The
 * server already blocks script schemes; this is a second check.
 */
export function isSafeRedirect(url: string): boolean {
  try {
    return !BLOCKED_SCHEMES.has(new URL(url).protocol);
  } catch {
    return false;
  }
}
