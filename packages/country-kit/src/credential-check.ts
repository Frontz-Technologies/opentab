/**
 * The only words a login check passes on: a wrong key, an outage, a service
 * error and a stored login that cannot be read. The screen swaps each for its
 * own sentence; the service's own text never leaves the check.
 */
export const CREDENTIAL_CHECK_CODES = [
  "invalid_credentials",
  "unreachable",
  "service_error",
  "decrypt_failed",
] as const;

export type CredentialCheckCode = (typeof CREDENTIAL_CHECK_CODES)[number];

/** The listed code a failed check carries, or null for any other text. */
export function credentialCheckCode(
  errors: readonly string[] | undefined,
): CredentialCheckCode | null {
  const first = errors?.[0];
  return (CREDENTIAL_CHECK_CODES as readonly string[]).includes(first ?? "")
    ? (first as CredentialCheckCode)
    : null;
}
