import { auth } from "@/lib/auth-server";
import { createMcpPost, getMcpConfig, isMcpEnabled } from "@/lib/mcp";

let post: ReturnType<typeof createMcpPost> | undefined;

/**
 * MCP endpoint (read-only tools). Off unless FEATURE_MCP is on: 404 then, as
 * if the route did not exist. Only POST is exported, so GET and DELETE answer
 * 405.
 */
export async function POST(request: Request): Promise<Response> {
  if (!isMcpEnabled()) return new Response(null, { status: 404 });
  post ??= createMcpPost({ auth, config: getMcpConfig() });
  return post(request);
}
