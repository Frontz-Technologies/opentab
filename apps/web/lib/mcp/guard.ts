import {
  hostHeaderValidationResponse,
  originValidationResponse,
} from "@modelcontextprotocol/server";
import type { McpConfig } from "./config";

/** Largest request body the endpoint reads. */
export const MAX_BODY_BYTES = 64 * 1024;

function refuse(status: number, message: string): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32000, message },
      id: null,
    }),
    { status, headers: { "content-type": "application/json" } },
  );
}

/**
 * Checks that run before the token is looked at: the `Host` must be exactly
 * the public host, an `Origin` (browsers send one) must be exactly the public
 * origin, and the body may not be announced larger than the cap. The SDK's
 * own helpers run too; they compare host names only, the exact checks add the
 * port. Returns the refusal, or null when the request may go on.
 */
export function guardRequest(
  request: Request,
  config: McpConfig,
): Response | null {
  const host = request.headers.get("host");
  if (!host || host.toLowerCase() !== config.host.toLowerCase()) {
    return refuse(403, "Forbidden host");
  }
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== config.origin) {
    return refuse(403, "Forbidden origin");
  }
  const hostname = new URL(config.origin).hostname;
  const sdk =
    hostHeaderValidationResponse(request, [hostname]) ??
    originValidationResponse(request, [hostname]);
  if (sdk) return sdk;
  const length = request.headers.get("content-length");
  if (length !== null && !(Number(length) <= MAX_BODY_BYTES)) {
    return refuse(413, "Request too large");
  }
  return null;
}
