import { UnsafeAddressError } from "@/lib/net-safety";
import type { MailboxErrorCode } from "./types";

const TIMEOUT_CODES = new Set([
  "ETIMEDOUT",
  "ETIMEOUT",
  "CONNECT_TIMEOUT",
  "GREETING_TIMEOUT",
  "UPGRADE_TIMEOUT",
]);

const CONNECT_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "NoConnection",
  "EConnectionClosed",
  "ClosedAfterConnectText",
]);

/** imapflow's own limits on what a server may send. */
const PROTOCOL_CODES = new Set([
  "LineTooLarge",
  "LiteralTooLarge",
  "TooManyTokens",
  "MAX_IMAP_NESTING_REACHED",
]);

const TLS_CODES = new Set([
  "ClosedAfterConnectTLS",
  "STARTTLS_INJECTION",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "HOSTNAME_MISMATCH",
]);

/**
 * Maps any thrown value to one of our codes. Reads only `code` and the
 * `authenticationFailed` / `tlsFailed` flags, never `message` or
 * `responseText`, so server text cannot leak.
 */
export function mapImapError(err: unknown): MailboxErrorCode {
  if (err instanceof UnsafeAddressError) {
    return err.reason === "unresolved" ? "connect_failed" : "unsafe_host";
  }
  if (typeof err !== "object" || err === null) return "unknown";
  const e = err as {
    code?: unknown;
    authenticationFailed?: unknown;
    tlsFailed?: unknown;
    mailboxMissing?: unknown;
  };
  if (e.authenticationFailed === true) return "auth_failed";
  if (e.mailboxMissing === true) return "folder_not_found";
  const code = typeof e.code === "string" ? e.code : "";
  if (TIMEOUT_CODES.has(code)) return "timeout";
  // Garbage or an endless line is not a certificate problem, even when imapflow
  // marks every STARTTLS upgrade error as `tlsFailed`.
  if (PROTOCOL_CODES.has(code) || code.startsWith("ParserError")) {
    return "connect_failed";
  }
  if (
    e.tlsFailed === true ||
    TLS_CODES.has(code) ||
    code.startsWith("CERT_") ||
    code.startsWith("ERR_TLS_") ||
    code.startsWith("ERR_SSL_")
  ) {
    return "tls_failed";
  }
  if (CONNECT_CODES.has(code)) return "connect_failed";
  return "unknown";
}

/**
 * Ends the run mid-mail (limit reached, mailbox paused). Not a failure: the
 * mail keeps its place and is read again next run; stored files stay known.
 */
export class StopRun extends Error {
  constructor() {
    super("stop_run");
    this.name = "StopRun";
  }
}

/**
 * Thrown when our own side failed (storage or database down), not the mail. The
 * run ends with an error and nothing counts against the mail.
 */
export class OwnSideFault extends Error {
  constructor() {
    super("own_side_fault");
    this.name = "OwnSideFault";
  }
}

/** SQLSTATE class 22 is bad data, class 23 a broken constraint. */
const MAIL_FAULT_STATE = /^2[23][0-9A-Z]{3}$/;

/**
 * True when the database refused the mail's own data (a value it cannot hold, a
 * broken constraint). Drizzle wraps the driver error, so read the `cause`
 * chain.
 */
export function isDatabaseDataFault(err: unknown): boolean {
  let current: unknown = err;
  for (
    let depth = 0;
    depth < 5 && typeof current === "object" && current !== null;
    depth++
  ) {
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === "string" && MAIL_FAULT_STATE.test(code)) return true;
    current = cause;
  }
  return false;
}

const refusedFiles = new WeakMap<object, string>();

/** Remembers the (safe) name of the file whose storing raised `err`. */
export function rememberRefusedFile(err: unknown, name: string): void {
  if (typeof err === "object" && err !== null) refusedFiles.set(err, name);
}

/** The name remembered for `err`, or an empty string. */
export function refusedFileName(err: unknown): string {
  return typeof err === "object" && err !== null
    ? (refusedFiles.get(err) ?? "")
    : "";
}
