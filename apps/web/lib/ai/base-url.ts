import { assertPublicAddress, UnsafeAddressError } from "@/lib/net-safety";

export type AiBaseUrlRejection =
  | "invalid"
  | "scheme"
  | "credentials"
  | "private";

export type AiBaseUrlResult =
  | { ok: true; url: string }
  | { ok: false; reason: AiBaseUrlRejection };

/**
 * Self-hosters can opt in to plain `http:` and private addresses (for a model
 * server on their own network). It comes only from the deployment env, never
 * from stored or user-supplied settings, so an org admin cannot enable it.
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
 * Validates an AI provider base URL and returns it normalised (no trailing
 * slash). Address rules (private, loopback, link-local, metadata, DNS answers)
 * come from `lib/net-safety`; this function adds only the AI-specific rules.
 * Run it when saving and again when the URL is used.
 */
export async function validateAiBaseUrl(
  raw: string,
  opts: { allowPrivate: boolean },
): Promise<AiBaseUrlResult> {
  const parsed = parseBaseUrl(raw);
  const rejection = checkShape(parsed, opts.allowPrivate);
  if (rejection || !parsed) {
    return { ok: false, reason: rejection ?? "invalid" };
  }

  // Private mode still resolves the host: link-local and metadata addresses
  // are refused there too.
  try {
    await assertPublicAddress(parsed.hostname, {
      allowPrivate: opts.allowPrivate,
    });
  } catch (err) {
    const reason = err instanceof UnsafeAddressError ? "private" : "invalid";
    return { ok: false, reason };
  }

  const path = parsed.pathname.replace(/\/+$/, "");
  return { ok: true, url: `${parsed.origin}${path}` };
}
