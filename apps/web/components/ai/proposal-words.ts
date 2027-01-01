import { formatNumber } from "@/lib/currency";
import type { NumberFormat } from "@/lib/validation/money";

/** The `ai.proposal` translator, as far as these texts need it. */
type Words = {
  (key: never, values?: never): string;
  has(key: never): boolean;
};

/** `taxLabel` of the server: head, an exemption, the base and the tax. */
const TAX =
  /^([\s\S]*?)(?: exempt ([\s\S]*?): ([\s\S]*?))? base (-?\d+(?:\.\d+)?) tax (-?\d+(?:\.\d+)?)$/;
/** `paymentText` of the server. */
const PAYMENT =
  /^(\d{4}-\d{2}-\d{2}) (-?\d+(?:\.\d+)?) ([A-Z]{3})(?: ([\s\S]*))? \((active|void)\)$/;

/**
 * A value the server composed from several parts, or a list of codes, in the
 * user's language and formats; null for any other value.
 */
export function composed(
  field: string,
  value: string,
  words: Words,
  category: (code: string) => string,
  numberFormat: NumberFormat,
  date: (iso: string) => string,
): string | null {
  const t = (key: string, values?: Record<string, string>) =>
    words(key as never, values as never);
  const money = (v: string) => formatNumber(Number(v), numberFormat);
  if (field === "notices") {
    return value
      .split(", ")
      .map((code) =>
        words.has(`notices.${code}` as never) ? t(`notices.${code}`) : code,
      )
      .join(" ");
  }
  if (/^lines\.\d+\.taxes$/.test(field)) {
    return value
      .split("; ")
      .map((part) => {
        const m = TAX.exec(part);
        if (!m) return part;
        const [, head, code, reason, base, amount] = m;
        const tax = head
          .replace(/^VAT\b/, t("values.vat"))
          .replace(/\((\w+)\)/, (_, c) => `(${category(c)})`);
        const exempt =
          code === undefined
            ? ""
            : ` ${t("values.exempt", { reason: `${code} ${reason}`.trim() })}`;
        return t("taxText", {
          tax: `${tax}${exempt}`,
          base: money(base),
          amount: money(amount),
        });
      })
      .join("; ");
  }
  const paid = /^payments\.\d+$/.test(field) ? PAYMENT.exec(value) : null;
  if (!paid) return null;
  const [, on, amount, currency, reference, state] = paid;
  return [
    date(on),
    `${money(amount)} ${currency}`,
    reference,
    t(`values.${state}`),
  ]
    .filter(Boolean)
    .join(" · ");
}
