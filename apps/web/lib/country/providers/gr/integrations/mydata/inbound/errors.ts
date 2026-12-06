export type MydataInboundErrorCode =
  | "invalid_query"
  | "no_credentials"
  | "auth"
  | "bad_request"
  | "endpoint_not_found"
  | "rate_limited"
  | "server_error"
  | "timeout"
  | "network"
  | "redirect"
  | "too_large"
  | "unsupported_encoding"
  | "not_xml"
  | "unsafe_xml"
  | "invalid_document"
  | "aade_error"
  | "pagination_loop";

const MESSAGES: Record<MydataInboundErrorCode, string> = {
  invalid_query: "Invalid myDATA request query",
  no_credentials: "No active myDATA credentials for this organisation",
  auth: "myDATA rejected the credentials",
  bad_request: "myDATA rejected the request",
  endpoint_not_found: "myDATA endpoint not found",
  rate_limited: "myDATA rate limit reached",
  server_error: "myDATA server error",
  timeout: "myDATA request timed out",
  network: "myDATA network error",
  redirect: "myDATA answered with a redirect",
  too_large: "myDATA response is too large",
  unsupported_encoding: "myDATA response encoding is not supported",
  not_xml: "myDATA response is not well-formed XML",
  unsafe_xml: "myDATA response uses XML features that are not allowed",
  invalid_document: "myDATA response does not match the expected document",
  aade_error: "myDATA reported an operational error",
  pagination_loop: "myDATA paging did not advance",
};

export interface MydataInboundErrorDetails {
  status?: number;
  retryAfterMs?: number;
  /** AADE error code numbers only. */
  aadeCodes?: number[];
  /** Schema paths only, never values. */
  paths?: string[];
}

/**
 * Error for the read-only myDATA calls. It carries a code and a fixed
 * message and never a response body, URL, header or response text, so it is
 * safe to log and to store.
 */
export class MydataInboundError extends Error {
  readonly code: MydataInboundErrorCode;
  readonly status?: number;
  readonly retryAfterMs?: number;
  readonly aadeCodes?: number[];
  readonly paths?: string[];

  constructor(
    code: MydataInboundErrorCode,
    details: MydataInboundErrorDetails = {},
  ) {
    super(MESSAGES[code]);
    this.name = "MydataInboundError";
    this.code = code;
    this.status = details.status;
    this.retryAfterMs = details.retryAfterMs;
    this.aadeCodes = details.aadeCodes;
    this.paths = details.paths;
  }

  toJSON() {
    return {
      name: this.name,
      code: this.code,
      status: this.status,
      retryAfterMs: this.retryAfterMs,
      aadeCodes: this.aadeCodes,
      paths: this.paths,
    };
  }
}
