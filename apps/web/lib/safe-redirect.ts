const BLOCKED_SCHEMES = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
  "about:",
]);

/**
 * An address the server sent us to continue an OAuth request. The server
 * already refuses script schemes in registered redirect addresses; this is a
 * second check before the browser is sent there.
 */
export function isSafeRedirect(url: string): boolean {
  try {
    return !BLOCKED_SCHEMES.has(new URL(url).protocol);
  } catch {
    return false;
  }
}
