/**
 * Private mail servers and any port are opt-in via deployment env only, never
 * from stored or user-supplied settings.
 */
export function isPrivateMailboxAllowed(): boolean {
  return process.env.ALLOW_PRIVATE_MAILBOX_HOSTS === "true";
}

export type Endpoint =
  | { ok: true; port: number; secure: boolean; doSTARTTLS: boolean }
  | { ok: false; code: "invalid_port" };

/**
 * No cleartext mode: tls is implicit TLS, starttls must upgrade or fail.
 * Without the opt-in only standard ports are allowed, blocking port scans.
 */
export function buildEndpoint(
  input: { port: number; security: "tls" | "starttls" },
  opts: { allowPrivate: boolean },
): Endpoint {
  const { port, security } = input;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, code: "invalid_port" };
  }
  if (!opts.allowPrivate) {
    const standard =
      (security === "tls" && port === 993) ||
      (security === "starttls" && port === 143);
    if (!standard) return { ok: false, code: "invalid_port" };
  }
  return security === "tls"
    ? { ok: true, port, secure: true, doSTARTTLS: false }
    : { ok: true, port, secure: false, doSTARTTLS: true };
}
