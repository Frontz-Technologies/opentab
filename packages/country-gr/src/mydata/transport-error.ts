import {
  HostError,
  TRANSPORT_MESSAGE_PREFIX,
  type StoredTransportCode,
} from "@opentab/country-kit";

/** Why a myDATA call did not get an answer. Fixed set, safe to store and show. */
export type MyDataTransportCode = StoredTransportCode;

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
  if (err instanceof HostError) {
    if (err.code === "host_not_allowed" || err.code === "setup") return "setup";
    if (err.code !== "fetch_failed") return err.code;
  }
  return "network";
}
