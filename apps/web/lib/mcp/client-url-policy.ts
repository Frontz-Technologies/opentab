import { isIP } from "node:net";

/**
 * Which client document URLs we will fetch. The fetch itself (public
 * addresses only, pinned, no redirects) is done by the library's transport;
 * this is the policy in front of it. Any https host with a real name, no
 * user-info, default port; narrowed to the list when one is configured.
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
