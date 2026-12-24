import { capabilityReason } from "@/components/forms/capability-error";
// Deep import on purpose: the index pulls server code into this client bundle.
import { DEMO_REASON } from "@/lib/permissions/demo-limits";
import type { CapabilityErrorDto } from "@/lib/capabilities";

/**
 * Maps mailbox module error codes to settings.mailbox.errors keys; the module
 * never returns server text, and the map also words saved last_error.
 */

/** The module's codes, plus the one the settings actions add. */
export const MAILBOX_ERROR_CODES = [
  "unsafe_host",
  "invalid_port",
  "invalid_input",
  "password_required",
  "not_configured",
  "folder_not_found",
  "connect_failed",
  "tls_failed",
  "auth_failed",
  "timeout",
  "throttled",
  "handler_failed",
  "concurrent_run",
  "unknown",
] as const;

/**
 * A refused role or the demo account is shown with `common.noPermission` or
 * `common.demoNotAvailable`, so neither has a message key.
 */
export type MailboxActionCode =
  (typeof MAILBOX_ERROR_CODES)[number] | "forbidden" | "demo";

const KNOWN = new Set<string>(MAILBOX_ERROR_CODES);

/** Message key (under `settings.mailbox`) for any stored or returned code. */
export function mailboxErrorKey(code: string | null | undefined): string {
  return `errors.${code && KNOWN.has(code) ? code : "unknown"}`;
}

const MICROSOFT_HOSTS = [
  "outlook.com",
  "office365.com",
  "hotmail.com",
  "live.com",
];

/** True for Microsoft's mail hosts, which no longer take a password over IMAP. */
export function isMicrosoftHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return MICROSOFT_HOSTS.some((m) => h === m || h.endsWith(`.${m}`));
}

/** The code a failed capability result stands for, for `mailboxErrorKey`. */
export function mailboxCodeOf(error: CapabilityErrorDto): MailboxActionCode {
  if (error.code === "forbidden") {
    return capabilityReason(error) === DEMO_REASON ? "demo" : "forbidden";
  }
  if (error.code === "invalid_input" && !capabilityReason(error)) {
    return "invalid_input";
  }
  const reason = capabilityReason(error);
  return reason && KNOWN.has(reason)
    ? (reason as MailboxActionCode)
    : "unknown";
}
