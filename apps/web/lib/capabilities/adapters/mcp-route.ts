import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { Db } from "@opentab/db";
import { createLogger } from "@/lib/logging";
import { mcpRateLimit, type RateLimit } from "@/lib/rate-limit";
import {
  checkAccess,
  guardRequest,
  MAX_BODY_BYTES,
  MCP_SCOPE,
  OFFERED_SCOPES,
  type McpConfig,
} from "@/lib/mcp";
import { contextForMcp, type ExecutionContext } from "../core/context";
import { registerCapabilityTools } from "./mcp";

const log = createLogger("mcp");

type Auth = Parameters<typeof requireMcpAuth>[0];

export interface McpRouteDeps {
  auth: Auth;
  config: McpConfig;
  /** Database for the per-call checks and the tools. Tests only. */
  db?: Db;
  /** Call limit. Tests only. */
  rateLimit?: RateLimit;
  /** Scopes the server offers. Tests only; defaults to the real list. */
  offeredScopes?: readonly string[];
}

/** The data scopes the sign-in names when it asks a client to connect again. */
const dataScopes = (offered: readonly string[]) =>
  offered.filter((s) => s.startsWith("mcp:"));

function jsonError(
  status: number,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32001, message },
      id: null,
    }),
    { status, headers: { "content-type": "application/json", ...headers } },
  );
}

/**
 * POST handler for /api/mcp: host/origin/size, token, rate limit, DB checks.
 * Context comes from the verified user, never from caller-supplied data.
 */
export function createMcpPost(deps: McpRouteDeps) {
  const {
    auth,
    config,
    db,
    rateLimit = mcpRateLimit,
    offeredScopes = OFFERED_SCOPES,
  } = deps;
  const challengeScopes = dataScopes(offeredScopes);
  const contexts = new WeakMap<Request, ExecutionContext>();

  const mcpHandler = createMcpHandler(
    (mcpCtx) => {
      const ctx = mcpCtx.requestInfo && contexts.get(mcpCtx.requestInfo);
      if (!ctx) throw new Error("mcp: no verified context for this request");
      const server = new McpServer({ name: "opentab", version: "0.1.0" });
      // The whole registry: a query added there is served with no change
      // here. The adapter serves queries only.
      registerCapabilityTools(server, ctx);
      return server;
    },
    { legacy: "reject", maxRequestBodySize: MAX_BODY_BYTES },
  );

  const secured = requireMcpAuth(
    auth,
    async (request, claims) => {
      const sub = String(claims.sub);
      const clientId = String(claims.azp);
      const limit = await rateLimit.consume(`${sub}:${clientId}`);
      if (!limit.ok) {
        const headers = { "retry-after": String(limit.retryAfterSec) };
        return limit.unavailable
          ? jsonError(503, "Try again later", headers)
          : jsonError(429, "Too many requests", headers);
      }
      const access = await checkAccess(claims, db);
      if (!access.ok) {
        log.warn("mcp call refused", { reason: access.reason });
        return jsonError(
          access.status,
          access.status === 401
            ? "Access is no longer granted. Connect again."
            : "This account cannot use this connection.",
          access.status === 401
            ? {
                "www-authenticate": `Bearer error="invalid_token", resource_metadata="${config.origin}/.well-known/oauth-protected-resource/api/mcp", scope="${challengeScopes.join(" ")}"`,
              }
            : {},
        );
      }
      const ctx = await contextForMcp(access.userId, clientId, db);
      if (!ctx) return jsonError(401, "Access is no longer granted.");
      contexts.set(request, ctx);
      return mcpHandler.fetch(request, {
        // The token itself is never handed on.
        authInfo: { token: "", clientId, scopes: [MCP_SCOPE] },
      });
    },
    {
      resource: config.resource,
      requiredScopes: [MCP_SCOPE],
      challengeScopes,
    },
  );

  return async function POST(request: Request): Promise<Response> {
    const refused = guardRequest(request, config);
    if (refused) return refused;
    return secured(request);
  };
}
