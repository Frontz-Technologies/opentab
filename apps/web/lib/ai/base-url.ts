import { assertPublicAddress, UnsafeAddressError } from "@/lib/net-safety";
import { nativeAddressFor } from "./presets";

export type AiBaseUrlRejection =
  | "invalid"
  | "scheme"
  | "credentials"
  | "private"
  | "timeout"
  | "native_path"
  | "not_found";

export type AiBaseUrlResult =
  { ok: true; url: string } | { ok: false; reason: AiBaseUrlRejection };

/**
 * Plain http: and private addresses are opt-in for self-hosters, env-only,
 * never from stored or user settings, so org admins cannot enable it.
 */
export function isPrivateBaseUrlAllowed(): boolean {
  return process.env.AI_ALLOW_PRIVATE_BASE_URL === "true";
}

function parseBaseUrl(raw: string): URL | null {
  try {
    return new URL(raw.trim());
  } catch {
    return null;
  }
}

/** Static rules that need no network: shape, scheme, credentials. */
function checkShape(
  parsed: URL | null,
  allowPrivate: boolean,
): AiBaseUrlRejection | null {
  // The href check also catches an empty query or fragment ("https://a.com/?").
  if (!parsed || /[?#]/.test(parsed.href)) {
    return "invalid";
  }
  const schemeOk =
    parsed.protocol === "https:" ||
    (allowPrivate && parsed.protocol === "http:");
  if (!schemeOk) return "scheme";
  if (parsed.username || parsed.password) return "credentials";
  return null;
}

/**
 * Validates an AI provider base URL; returns it normalised (no trailing slash).
 * Address rules come from lib/net-safety; this adds only AI-specific rules.
 * Run it on save and again on use. `orgId` is the key for the host lookup's
 * share of parallel lookups. `timeout`: the name was not looked up in time.
 */
export async function validateAiBaseUrl(
  raw: string,
  opts: { allowPrivate: boolean; orgId: string },
): Promise<AiBaseUrlResult> {
  const parsed = parseBaseUrl(raw);
  const rejection = checkShape(parsed, opts.allowPrivate);
  if (rejection || !parsed) {
    return { ok: false, reason: rejection ?? "invalid" };
  }
  // A maker's own host with another path would be treated as compatible.
  if (nativeAddressFor(parsed.href))
    return { ok: false, reason: "native_path" };

  // Private mode still resolves the host: link-local and metadata addresses
  // are refused there too.
  try {
    await assertPublicAddress(parsed.hostname, {
      allowPrivate: opts.allowPrivate,
      lookupKey: opts.orgId,
    });
  } catch (err) {
    if (err instanceof UnsafeAddressError) {
      return { ok: false, reason: "private" };
    }
    const code = (err as { code?: unknown } | null)?.code;
    // A well-formed URL whose host name does not exist (a typo).
    if (code === "ENOTFOUND" || code === "ENODATA") {
      return { ok: false, reason: "not_found" };
    }
    return { ok: false, reason: code === "ETIMEDOUT" ? "timeout" : "invalid" };
  }

  const path = parsed.pathname.replace(/\/+$/, "");
  return { ok: true, url: `${parsed.origin}${path}` };
}
