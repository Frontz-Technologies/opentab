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

/**
 * Stored text of a document refused before sending: a line at 0% VAT has no
 * exemption reason. The screen swaps it for the `vatExemptionRequired` sentence.
 */
export const VAT_EXEMPTION_REQUIRED_MESSAGE = "vat:exemption_required";

/** `invoices` namespace key for a transport code. */
export const TRANSPORT_MESSAGE_KEYS = {
  network: "transportNetwork",
  timeout: "transportTimeout",
  too_large: "transportTooLarge",
  redirect: "transportRedirect",
  setup: "transportSetup",
} as const satisfies Record<StoredTransportCode, string>;

/** Message keys a stored error can need. */
export type StoredErrorKey =
  (typeof TRANSPORT_MESSAGE_KEYS)[StoredTransportCode] | "vatExemptionRequired";

/** `storedErrorText` for a list of messages joined with "; ". */
export function storedErrorsText(
  joined: string,
  t: (key: StoredErrorKey) => string,
): string {
  return joined
    .split("; ")
    .map((part) => storedErrorText(part, t))
    .join("; ");
}

/** Text to show for a stored error: a transport code is translated, other text kept. */
export function storedErrorText(
  message: string,
  t: (key: StoredErrorKey) => string,
): string {
  if (message === VAT_EXEMPTION_REQUIRED_MESSAGE)
    return t("vatExemptionRequired");
  const code = storedTransportCode(message);
  return code ? t(TRANSPORT_MESSAGE_KEYS[code]) : message;
}
