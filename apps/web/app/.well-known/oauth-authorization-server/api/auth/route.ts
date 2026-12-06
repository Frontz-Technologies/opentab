import { auth } from "@/lib/auth-server";
import { isMcpEnabled } from "@/lib/mcp";

// Authorization server metadata (RFC 8414). The issuer is the auth base URL
// (`/api/auth`), so the document lives at the issuer-inserted path. Answers
// 404 unless FEATURE_MCP is on.
export async function GET(request: Request): Promise<Response> {
  if (!isMcpEnabled()) return new Response(null, { status: 404 });
  return auth.handler(request);
}

export const HEAD = GET;
