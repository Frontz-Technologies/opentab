import type { useTranslations } from "next-intl";
import type { getTranslations } from "next-intl/server";
import type { FormatMoneyOptions } from "@/lib/currency";
import type { Difference } from "@/lib/inbox/reconcile-types";
import { formatAmount } from "./format-amount";

type Translate =
  | Awaited<ReturnType<typeof getTranslations>>
  | ReturnType<typeof useTranslations>;

/** What a card line needs to write numbers and days for the reader. */
export type CardFormat = {
  numberFormat: FormatMoneyOptions["numberFormat"];
  /** A stored ISO day in the reader's locale; null stays null. */
  day: (iso: string | null) => string | null;
};

/** One difference of a review: yours against the source, money in its currency. `prefix` names the message keys of the line. */
export function differenceLine(
  t: Translate,
  d: Difference,
  all: Difference[],
  currency: string | null,
  fmt: CardFormat,
  prefix = "todo.diff",
): string {
  const money = ["amount", "vat", "owed", "withheld"].includes(d.field);
  // Yours is in your currency, which is named when the currency differs.
  const yourCurrency =
    all.find((x) => x.field === "currency")?.ours ?? currency;
  const value = (v: string | null, own: string | null) =>
    v === null
      ? "-"
      : money
        ? formatAmount(v, own, fmt.numberFormat)
        : d.field === "date"
          ? (fmt.day(v) ?? v)
          : d.field === "kind"
            ? t(`todo.kindName.${v}`)
            : v;
  return t(`${prefix}.${d.field}`, {
    yours: value(d.ours, yourCurrency),
    source: value(d.theirs, currency),
  });
}
