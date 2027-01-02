import { isIP } from "node:net";

/**
 * Any https host with a real name, narrowed by a configured list. The transport
 * enforces public-only, pinned, no redirects.
 */
export function isClientDocumentUrlAllowed(
  clientIdUrl: string,
  allowedHosts: readonly string[] = [],
): boolean {
  let url: URL;
  try {
    url = new URL(clientIdUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port !== "") return false;
  const host = url.hostname.toLowerCase();
  if (isIP(host.replace(/^\[|\]$/g, "")) !== 0) return false;
  if (!host.includes(".") || host.endsWith(".")) return false;
  if (allowedHosts.length > 0 && !allowedHosts.includes(host)) return false;
  return true;
}
