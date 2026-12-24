import { HostError } from "@opentab/country-kit";
import { createLogger } from "@/lib/logging";
import {
  AllowlistError,
  isListed,
  OutboundConfigError,
  outboundAllowlist,
  OPERATOR_LOOKUPS,
  safeFetch,
  SafeFetchError,
} from "@/lib/net-safety";
import type { HostDeps } from "./host";

/** The fixed code of a fetch failure; the original text can name a host. */
function fetchFailure(err: unknown): HostError | undefined {
  if (err instanceof AllowlistError || err instanceof OutboundConfigError) {
    return new HostError("setup");
  }
  if (!(err instanceof SafeFetchError)) return undefined;
  if (err.message === "Request timed out") return new HostError("timeout");
  if (err.message === "Response too large") return new HostError("too_large");
  if (
    err.message === "Too many redirects" ||
    err.message === "Redirects are not allowed"
  ) {
    return new HostError("redirect");
  }
  return undefined;
}

export const defaultHostDeps: HostDeps = {
  async fetch(url, init) {
    try {
      const res = await safeFetch(url, {
        ...init,
        lookupKey: OPERATOR_LOOKUPS,
      });
      return {
        status: res.status,
        headers: res.headers as Record<string, string | string[] | undefined>,
        body: res.body,
      };
    } catch (err) {
      throw fetchFailure(err) ?? err;
    }
  },
  isOperatorListed: (url) => isListed(outboundAllowlist(), url),
  logger: createLogger,
};
