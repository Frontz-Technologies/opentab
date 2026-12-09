/**
 * The public base URL of the app for share links. It comes from the
 * environment and never from the request's Host header, which a visitor
 * could set to make the app mail a link to another site.
 */
export function getShareBaseUrl(): string | null {
  const raw = process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** The full link for a token, or null when no app URL is configured. */
export function buildShareLink(token: string): string | null {
  const base = getShareBaseUrl();
  return base ? `${base}/share/package/${token}` : null;
}

/** True for localhost, loopback and private-network hosts: a link to one is useless to an outsider. */
export function isPrivateHost(baseUrl: string): boolean {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host === "[::1]" || host.startsWith("[fc") || host.startsWith("[fd")) {
    return true;
  }
  const m = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}
