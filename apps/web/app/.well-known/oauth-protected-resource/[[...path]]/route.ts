import { auth } from "@/lib/auth-server";
import { isMcpEnabled } from "@/lib/mcp";

// Protected resource metadata (RFC 9728) for the MCP plugin. 404 unless
// FEATURE_MCP is on; then GET and HEAD serve, other methods 405.
export async function GET(request: Request): Promise<Response> {
  if (!isMcpEnabled()) return new Response(null, { status: 404 });
  return auth.handler(request);
}

export const HEAD = GET;

// Exported so that, with the flag off, these answer 404 and not Next's own 405.
async function otherMethod(): Promise<Response> {
  if (!isMcpEnabled()) return new Response(null, { status: 404 });
  return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
}

export const POST = otherMethod;
export const PUT = otherMethod;
export const PATCH = otherMethod;
export const DELETE = otherMethod;
export const OPTIONS = otherMethod;
