import { sanitizeUntrusted } from "@/lib/tool-catalogue";

/** Roles that may connect an outside app. Members are refused. */
const MCP_ROLES = ["owner", "admin", "accountant"] as const;

export function canUseMcp(role: string): boolean {
  return (MCP_ROLES as readonly string[]).includes(role);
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

function hostOf(uri: string): string | null {
  try {
    const url = new URL(uri);
    // An address with no host (mailto:, data:) has nothing to show the user.
    return url.host || null;
  } catch {
    return null;
  }
}

/**
 * What the consent page shows. The client name comes from a document anyone
 * can publish, so it is sanitized and always shown next to the host. A
 * request whose `redirect_uri` is not one the client registered, or that
 * asks for any scope but `mcp:read` and `offline_access`, is invalid.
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
  const clientHost = hostOf(params.clientId);
  const redirectHost = hostOf(params.redirectUri);
  if (!clientHost || !redirectHost) return { kind: "invalid" };
  if (!client.redirectUris?.includes(params.redirectUri)) {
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
