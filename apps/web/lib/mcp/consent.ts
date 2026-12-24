import { can, type Role } from "@/lib/permissions";
import { sanitizeUntrusted } from "@/lib/security";

/** Roles that may connect an outside app. Members are refused. */
export function canUseMcp(role: string): boolean {
  return can(role as Role, "mcp.use");
}

/** Scopes a request may carry: the one data scope, and refresh tokens. */
const ALLOWED_SCOPES = new Set(["mcp:read", "offline_access"]);

export interface ConsentParams {
  clientId?: string;
  redirectUri?: string;
  scope?: string;
}

export interface ConsentClient {
  name: string | null;
  redirectUris: readonly string[] | null;
  disabled: boolean | null;
}

export type ConsentView =
  | {
      kind: "ok";
      /** Sanitized, one line, at most 60 characters. */
      clientName: string;
      /** Host the client's document was fetched from. */
      clientHost: string;
      /** Host the user returns to, only when it differs from `clientHost`. */
      redirectHost: string | null;
    }
  | { kind: "invalid" }
  | { kind: "forbidden" };

/** The host of an address, whole, or null when it is no URL or has no host. */
export function urlHost(uri: string): string | null {
  try {
    const url = new URL(uri);
    // An address with no host (mailto:, data:) has nothing to show the user.
    return url.host || null;
  } catch {
    return null;
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Redirect must be one the client registered. For http loopback URIs the port
 * is ignored: desktop apps pick a free port each time.
 */
function isRegisteredRedirect(
  uri: string,
  registered: readonly string[] | null,
): boolean {
  if (!registered) return false;
  if (registered.includes(uri)) return true;
  try {
    const url = new URL(uri);
    if (url.protocol !== "http:" || !LOOPBACK_HOSTS.has(url.hostname)) {
      return false;
    }
    return registered.some((r) => {
      const reg = new URL(r);
      return (
        reg.protocol === "http:" &&
        reg.hostname === url.hostname &&
        reg.pathname === url.pathname &&
        reg.search === url.search
      );
    });
  } catch {
    return false;
  }
}

/**
 * Consent page view. The client name is attacker-controlled: sanitize it and
 * always show it beside the host. Reject unregistered redirect_uri and any
 * scope beyond mcp:read and offline_access.
 */
export function describeConsent(
  params: ConsentParams,
  client: ConsentClient | undefined,
  role: string,
): ConsentView {
  if (!canUseMcp(role)) return { kind: "forbidden" };
  if (!client || client.disabled || !params.clientId || !params.redirectUri) {
    return { kind: "invalid" };
  }
  const clientHost = urlHost(params.clientId);
  const redirectHost = urlHost(params.redirectUri);
  if (!clientHost || !redirectHost) return { kind: "invalid" };
  if (!isRegisteredRedirect(params.redirectUri, client.redirectUris)) {
    return { kind: "invalid" };
  }
  const scopes = (params.scope ?? "").split(" ").filter(Boolean);
  if (
    !scopes.includes("mcp:read") ||
    !scopes.every((s) => ALLOWED_SCOPES.has(s))
  ) {
    return { kind: "invalid" };
  }
  return {
    kind: "ok",
    clientName: sanitizeUntrusted(client.name ?? "", 60) || clientHost,
    clientHost,
    redirectHost: redirectHost === clientHost ? null : redirectHost,
  };
}
