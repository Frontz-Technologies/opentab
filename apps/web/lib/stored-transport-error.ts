/**
 * Client-safe half of the transport-failure text. A failed call is stored as
 * `transport:<code>`; the screen swaps it for a translated sentence.
 */
export const TRANSPORT_MESSAGE_PREFIX = "transport:";

const CODES = ["network", "timeout", "too_large", "redirect", "setup"] as const;

export type StoredTransportCode = (typeof CODES)[number];

/** The code of a stored transport message, or null for any other text. */
export function storedTransportCode(
  message: string | null | undefined,
): StoredTransportCode | null {
  if (!message?.startsWith(TRANSPORT_MESSAGE_PREFIX)) return null;
  const code = message.slice(TRANSPORT_MESSAGE_PREFIX.length);
  return (CODES as readonly string[]).includes(code)
    ? (code as StoredTransportCode)
    : null;
}

/** `invoices` namespace key for a transport code. */
export const TRANSPORT_MESSAGE_KEYS = {
  network: "transportNetwork",
  timeout: "transportTimeout",
  too_large: "transportTooLarge",
  redirect: "transportRedirect",
  setup: "transportSetup",
} as const satisfies Record<StoredTransportCode, string>;

/** `storedErrorText` for a list of messages joined with "; ". */
export function storedErrorsText(
  joined: string,
  t: (key: (typeof TRANSPORT_MESSAGE_KEYS)[StoredTransportCode]) => string,
): string {
  return joined
    .split("; ")
    .map((part) => storedErrorText(part, t))
    .join("; ");
}

/** Text to show for a stored error: a transport code is translated, other text kept. */
export function storedErrorText(
  message: string,
  t: (key: (typeof TRANSPORT_MESSAGE_KEYS)[StoredTransportCode]) => string,
): string {
  const code = storedTransportCode(message);
  return code ? t(TRANSPORT_MESSAGE_KEYS[code]) : message;
}
