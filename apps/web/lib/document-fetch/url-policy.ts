import { isIP } from "node:net";

export const MAX_LINK_LENGTH = 2048;

export type UrlBlockReason =
  | "invalid_url"
  | "too_long"
  | "not_https"
  | "bad_port"
  | "user_info"
  | "ip_literal"
  | "bad_host";

export type UrlCheck =
  | { ok: true; url: string; host: string }
  | { ok: false; reason: UrlBlockReason };

// Names that resolve to the local machine or a private network by convention.
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain"];

/**
 * Decides, without any network access, whether a provider link may be
 * fetched. The link was written by another company, so it is hostile input:
 * https only, port 443 only, no user info, a real multi-label DNS name, at
 * most 2048 characters. Address checks (private ranges, DNS answers,
 * redirects) happen later in `safeFetch`, on every hop.
 */
export function checkPdfUrl(raw: string): UrlCheck {
  const text = raw.trim();
  if (text.length > MAX_LINK_LENGTH) return { ok: false, reason: "too_long" };
  // `new URL` silently drops tabs and line breaks inside a link.
  if (text === "" || /[\u0000- \u007f]/.test(text)) {
    return { ok: false, reason: "invalid_url" };
  }

  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (parsed.protocol !== "https:") return { ok: false, reason: "not_https" };
  // The URL parser drops the default port, so any port left is not 443.
  if (parsed.port !== "") return { ok: false, reason: "bad_port" };
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "user_info" };
  }

  const host = parsed.hostname.toLowerCase();
  const bare =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (isIP(bare) !== 0) return { ok: false, reason: "ip_literal" };
  if (
    host.endsWith(".") ||
    !host.includes(".") ||
    LOCAL_SUFFIXES.some((s) => host.endsWith(s))
  ) {
    return { ok: false, reason: "bad_host" };
  }

  parsed.hash = "";
  return { ok: true, url: parsed.href, host };
}
