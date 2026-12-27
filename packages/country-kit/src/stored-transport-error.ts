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

/** The same refusal with the numbers of the lines, counted from 1. */
export const vatExemptionRequiredMessage = (lines: number[]) =>
  `${VAT_EXEMPTION_REQUIRED_MESSAGE}:${lines.join(",")}`;

const VAT_EXEMPTION_REQUIRED_LINES_PATTERN = /^\d+(,\d+)*$/;

/** Stored text of a document refused before sending: the tax authority has no category for a line's VAT rate. */
export const VAT_RATE_NOT_SUPPORTED_MESSAGE = "vat:rate_not_supported";

/** Stored text of a document refused before sending: its lines do not add up to its totals. */
export const LINE_TOTALS_MISMATCH_MESSAGE = "amounts:lines_mismatch";

/** Stored text of a credit note refused before sending: the organisation has no tax ID. */
export const NO_TAX_ID_MESSAGE = "mydata:no_tax_id";

/** Stored text of a credit note refused before sending: its parent invoice has no confirmed MARK. */
export const MISSING_PARENT_MARK_MESSAGE = "mydata:missing_parent_mark";

/** Stored text of a credit note refused before sending: the saved credentials cannot be read. */
export const CREDENTIALS_UNREADABLE_MESSAGE = "mydata:credentials_unreadable";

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
  | (typeof TRANSPORT_MESSAGE_KEYS)[StoredTransportCode]
  | "vatExemptionRequired"
  | "vatExemptionRequiredLines"
  | "vatRateNotSupported"
  | "lineTotalsMismatch"
  | "noTaxId"
  | "missingParentMark"
  | "credentialsUnreadable";

/** `storedErrorText` for a list of messages joined with "; ". */
export function storedErrorsText(
  joined: string,
  t: (key: StoredErrorKey, values?: { lines: string }) => string,
): string {
  return joined
    .split("; ")
    .map((part) => storedErrorText(part, t))
    .join("; ");
}

/** Stored message to `invoices` namespace key, for every stored text that is translated. */
const STORED_MESSAGE_KEYS = new Map<string, StoredErrorKey>([
  ...CODES.map(
    (code) =>
      [`${TRANSPORT_MESSAGE_PREFIX}${code}`, TRANSPORT_MESSAGE_KEYS[code]] as [
        string,
        StoredErrorKey,
      ],
  ),
  [VAT_EXEMPTION_REQUIRED_MESSAGE, "vatExemptionRequired"],
  [VAT_RATE_NOT_SUPPORTED_MESSAGE, "vatRateNotSupported"],
  [LINE_TOTALS_MISMATCH_MESSAGE, "lineTotalsMismatch"],
  [NO_TAX_ID_MESSAGE, "noTaxId"],
  [MISSING_PARENT_MARK_MESSAGE, "missingParentMark"],
  [CREDENTIALS_UNREADABLE_MESSAGE, "credentialsUnreadable"],
]);

/** Text to show for a stored error: a known stored code is translated, other text kept. */
export function storedErrorText(
  message: string,
  t: (key: StoredErrorKey, values?: { lines: string }) => string,
): string {
  const prefix = `${VAT_EXEMPTION_REQUIRED_MESSAGE}:`;
  if (message.startsWith(prefix)) {
    const numbers = message.slice(prefix.length);
    if (VAT_EXEMPTION_REQUIRED_LINES_PATTERN.test(numbers)) {
      return t("vatExemptionRequiredLines", {
        lines: numbers.split(",").join(", "),
      });
    }
  }
  const key = STORED_MESSAGE_KEYS.get(message);
  return key ? t(key) : message;
}

/** Is one stored text (without the "; " joining) one of our own codes? */
function isStoredRefusalPart(message: string): boolean {
  if (STORED_MESSAGE_KEYS.has(message)) return true;
  const prefix = `${VAT_EXEMPTION_REQUIRED_MESSAGE}:`;
  if (message.startsWith(prefix)) {
    return VAT_EXEMPTION_REQUIRED_LINES_PATTERN.test(
      message.slice(prefix.length),
    );
  }
  return false;
}

/** Is this stored text one of our own codes, never words of the tax authority? */
export function isStoredRefusal(message: string | null | undefined): boolean {
  if (!message) return false;
  return message.split("; ").every((part) => isStoredRefusalPart(part));
}
