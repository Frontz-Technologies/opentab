import { auth } from "@/lib/auth-server";
import { isMcpEnabled } from "@/lib/mcp";

// Protected resource metadata (RFC 9728), served by the MCP plugin.
// Answers 404 unless FEATURE_MCP is on; the plugin only answers GET and HEAD.
export async function GET(request: Request): Promise<Response> {
  if (!isMcpEnabled()) return new Response(null, { status: 404 });
  return auth.handler(request);
}

export const HEAD = GET;
