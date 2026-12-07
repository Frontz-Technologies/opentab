/**
 * Plain-language words for the codes the mailbox module returns. The module
 * never returns server text, so each code has exactly one message key under
 * `settings.mailbox.errors`. The same map words the saved `last_error`.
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
  "forbidden",
] as const;

export type MailboxActionCode = (typeof MAILBOX_ERROR_CODES)[number];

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
