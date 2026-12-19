// Browsers treat these hosts as secure contexts even over plain HTTP, so
// an http:// app URL on them is fine for local development.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// True for plain HTTP on a non-loopback host, e.g. http://nas.lan:3000.
// Passwords, session cookies and tax-authority keys cross unencrypted.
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
