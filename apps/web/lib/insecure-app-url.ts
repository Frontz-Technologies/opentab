// Browsers treat these hosts as secure contexts even over plain HTTP, so
// an http:// app URL on them is fine for local development.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// True when the app URL is plain HTTP on a host other than loopback, e.g.
// http://homelab:3456. OpenTab still works there, but passwords, session
// cookies and tax-authority keys cross the network unencrypted.
export function isInsecureAppUrl(appUrl: string | undefined): boolean {
  if (!appUrl) return false;
  let url: URL;
  try {
    url = new URL(appUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "http:") return false;
  const host = url.hostname.toLowerCase();
  return !LOOPBACK_HOSTS.has(host) && !host.endsWith(".localhost");
}
