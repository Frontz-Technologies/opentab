import { TRANSPORT_MESSAGE_PREFIX } from "@/lib/country/stored-transport-error";
import {
  AllowlistError,
  OutboundConfigError,
  SafeFetchError,
} from "@/lib/net-safety";

/** Why a myDATA call did not get an answer. Fixed set, safe to store and show. */
export type MyDataTransportCode =
  | "network"
  | "timeout"
  | "too_large"
  | "redirect"
  | "setup";

/**
 * A myDATA call failed before a usable answer arrived. It carries a code and
 * a fixed message only, never the host, address or the original text.
 */
export class MyDataTransportError extends Error {
  name = "MyDataTransportError";
  constructor(readonly code: MyDataTransportCode) {
    super(`myDATA transport error: ${code}`);
  }
  /** The text stored on a submission and shown after translation. */
  get storedMessage(): string {
    return `${TRANSPORT_MESSAGE_PREFIX}${this.code}`;
  }
}

/** Maps any failure of a call, or of building the client, to a fixed code. */
export function classifyTransportError(err: unknown): MyDataTransportCode {
  if (err instanceof MyDataTransportError) return err.code;
  if (err instanceof AllowlistError || err instanceof OutboundConfigError) {
    return "setup";
  }
  if (err instanceof SafeFetchError) {
    if (err.message === "Request timed out") return "timeout";
    if (err.message === "Response too large") return "too_large";
    if (
      err.message === "Too many redirects" ||
      err.message === "Redirects are not allowed"
    ) {
      return "redirect";
    }
  }
  return "network";
}
