import { auth } from "@/lib/auth-server";
import { createMcpPost, getMcpConfig, isMcpEnabled } from "@/lib/mcp";

let post: ReturnType<typeof createMcpPost> | undefined;

/**
 * MCP endpoint (read-only tools). Off unless FEATURE_MCP is on: 404 then, for
 * every method, as if the route did not exist. On, only POST is served; the
 * other methods answer 405.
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
