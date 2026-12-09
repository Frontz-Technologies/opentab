/**
 * Self-hosters can opt in to private mail servers and any port (a bridge
 * on a loopback port, a test server). It comes only from the deployment env,
 * never from stored or user-supplied settings.
 */
export function isPrivateMailboxAllowed(): boolean {
  return process.env.ALLOW_PRIVATE_MAILBOX_HOSTS === "true";
}

export type Endpoint =
  | { ok: true; port: number; secure: boolean; doSTARTTLS: boolean }
  | { ok: false; code: "invalid_port" };

/**
 * Port policy and TLS mapping. There is no cleartext mode: `tls` is implicit
 * TLS, `starttls` must upgrade or the connection fails. Without the opt-in only
 * the standard ports are allowed, so a hosted instance cannot be used as a
 * port scanner.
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
