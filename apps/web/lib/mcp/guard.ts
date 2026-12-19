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
 * Exact Host/Origin match plus body-size cap; SDK helpers compare host names
 * only, so these add the port. Returns the refusal, or null to continue.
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
