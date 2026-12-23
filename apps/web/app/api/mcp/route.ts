import { auth } from "@/lib/auth-server";
import { createMcpPost } from "@/lib/capabilities";
import { getMcpConfig, isMcpEnabled } from "@/lib/mcp";

let post: ReturnType<typeof createMcpPost> | undefined;

/**
 * MCP endpoint (read-only tools). Off unless FEATURE_MCP is on: 404. On, only
 * POST is served; other methods return 405.
 */
export async function POST(request: Request): Promise<Response> {
  if (!isMcpEnabled()) return new Response(null, { status: 404 });
  post ??= createMcpPost({ auth, config: getMcpConfig() });
  return post(request);
}

// Exported so that, with the flag off, these answer 404 like POST. Without an
// export Next answers 405 itself, which would show that the route exists.
async function otherMethod(): Promise<Response> {
  if (!isMcpEnabled()) return new Response(null, { status: 404 });
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}

export const GET = otherMethod;
export const HEAD = otherMethod;
export const PUT = otherMethod;
export const PATCH = otherMethod;
export const DELETE = otherMethod;
export const OPTIONS = otherMethod;
