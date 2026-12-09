import { createLogger } from "@/lib/logging";

type Env = Record<string, string | undefined>;

export interface McpConfig {
  /** Public origin of the app, no trailing slash, no path. */
  origin: string;
  /** Protected resource identifier: what access tokens are issued for. */
  resource: string;
  /** Host (with port, if any) the MCP route must be called on. */
  host: string;
  /** Lower-case client hosts allowed to connect. Empty means any https host. */
  allowedClientHosts: readonly string[];
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const log = createLogger("mcp");
// Next bundles this file once per route group, so a module-level variable would
// log once per bundle. The process-wide global makes it once per start.
const globalState = globalThis as { __mcpLastLoggedProblem?: string };

/**
 * Off unless `FEATURE_MCP` is exactly "on" and the public URL is usable. A bad
 * URL switches the feature off with a log line instead of throwing, so the
 * sign-in pages keep working.
 */
export function isMcpEnabled(env: Env = process.env): boolean {
  if (env.FEATURE_MCP !== "on") return false;
  try {
    getMcpConfig(env);
    return true;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (reason !== globalState.__mcpLastLoggedProblem) {
      globalState.__mcpLastLoggedProblem = reason;
      log.error("MCP is switched off: the public address is not usable", {
        reason,
      });
    }
    return false;
  }
}

/** `MCP_ALLOWED_CLIENT_HOSTS`: comma-separated host names, lower-cased. */
export function parseAllowedClientHosts(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Settings for the MCP endpoint. Audience and issuer come from the public app
 * URL, never from a request. Throws when the URL is missing, carries a path,
 * or is plain http on a host other than loopback.
 */
export function getMcpConfig(env: Env = process.env): McpConfig {
  const raw = env.NEXT_PUBLIC_APP_URL || env.APP_URL;
  if (!raw) {
    throw new Error(
      "FEATURE_MCP is on but NEXT_PUBLIC_APP_URL is not set. Set it to the public https address of this app.",
    );
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("NEXT_PUBLIC_APP_URL is not a valid URL.");
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error(
      "NEXT_PUBLIC_APP_URL must be an origin only: no path, query or fragment.",
    );
  }
  if (url.username || url.password) {
    throw new Error("NEXT_PUBLIC_APP_URL must not contain credentials.");
  }
  const isLoopback = LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback)) {
    throw new Error(
      "FEATURE_MCP needs a public https address in NEXT_PUBLIC_APP_URL (plain http works on localhost only).",
    );
  }
  return {
    origin: url.origin,
    resource: `${url.origin}/api/mcp`,
    host: url.host,
    allowedClientHosts: parseAllowedClientHosts(env.MCP_ALLOWED_CLIENT_HOSTS),
  };
}
