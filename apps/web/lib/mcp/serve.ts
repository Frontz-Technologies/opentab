import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { Db } from "@opentab/db";
import { createRateLimiter } from "@/lib/ai-shared";
import { db as sharedDb } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import {
  catalogueTools,
  getToolContextForUser,
  registerCatalogueTools,
  type ToolContext,
} from "@/lib/tool-catalogue";
import { checkAccess } from "./access";
import { MCP_SCOPE } from "./auth-plugins";
import type { McpConfig } from "./config";
import { guardRequest, MAX_BODY_BYTES } from "./guard";

const log = createLogger("mcp");

/** Tools served over MCP. A tool is not reachable until it is named here. */
const MCP_TOOL_NAMES = ["get_revenue_summary"];

const CALLS_PER_MINUTE = 30;

type Auth = Parameters<typeof requireMcpAuth>[0];

export interface McpRouteDeps {
  auth: Auth;
  config: McpConfig;
  /** Database for the per-call checks and the tools. Tests only. */
  db?: Db;
}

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
 * The `POST` handler of `/api/mcp`. In order: host, origin and size checks;
 * the token (signature, issuer, audience `resource`, expiry, `mcp:read`);
 * a per-user-and-client rate limit; the database check (consent, client,
 * membership, role); then the MCP server, built fresh for the request with a
 * context made from the verified user, never from anything the caller sends.
 */
export function createMcpPost(deps: McpRouteDeps) {
  const { auth, config, db } = deps;
  const limiter = createRateLimiter({
    max: CALLS_PER_MINUTE,
    windowMs: 60_000,
  });
  const tools = catalogueTools.filter((t) => MCP_TOOL_NAMES.includes(t.name));
  if (tools.length !== MCP_TOOL_NAMES.length) {
    throw new Error("mcp: a served tool is missing from the catalogue");
  }
  const contexts = new WeakMap<Request, ToolContext>();

  const mcpHandler = createMcpHandler(
    (mcpCtx) => {
      const ctx = mcpCtx.requestInfo && contexts.get(mcpCtx.requestInfo);
      if (!ctx) throw new Error("mcp: no verified context for this request");
      const server = new McpServer({ name: "opentab", version: "0.1.0" });
      registerCatalogueTools(server, tools, ctx);
      return server;
    },
    { legacy: "reject", maxRequestBodySize: MAX_BODY_BYTES },
  );

  const secured = requireMcpAuth(
    auth,
    async (request, claims) => {
      const sub = String(claims.sub);
      const clientId = String(claims.azp);
      const limit = limiter.check(`${sub}:${clientId}`);
      if (!limit.allowed) {
        return jsonError(429, "Too many requests", { "retry-after": "60" });
      }
      const access = await checkAccess(claims, db ?? sharedDb);
      if (!access.ok) {
        log.warn("mcp call refused", { reason: access.reason });
        return jsonError(
          access.status,
          access.status === 401
            ? "Access is no longer granted. Connect again."
            : "This account cannot use this connection.",
          access.status === 401
            ? {
                "www-authenticate": `Bearer error="invalid_token", resource_metadata="${config.origin}/.well-known/oauth-protected-resource/api/mcp"`,
              }
            : {},
        );
      }
      const ctx = await getToolContextForUser(access.userId, db);
      if (!ctx) return jsonError(401, "Access is no longer granted.");
      contexts.set(request, ctx);
      return mcpHandler.fetch(request, {
        // The token itself is never handed on.
        authInfo: { token: "", clientId, scopes: [MCP_SCOPE] },
      });
    },
    { resource: config.resource, requiredScopes: [MCP_SCOPE] },
  );

  return async function POST(request: Request): Promise<Response> {
    const refused = guardRequest(request, config);
    if (refused) return refused;
    return secured(request);
  };
}
