import { localizeSeparators, type NumberFormat } from "@/lib/validation/money";

export interface FormatMoneyOptions {
  /**
   * `true` always abbreviates ("€12.3M"), `"auto"` abbreviates from 10,000 up,
   * `false` (default) never does.
   */
  compact?: boolean | "auto";
  /** Separator convention; defaults to the org-default "eu". */
  numberFormat?: NumberFormat;
}

const COMPACT_FROM = 10_000;

// Building an Intl.NumberFormat parses currency metadata and locale rules.
// Money grids re-run this on every render, so reuse instances per
// (currency, compact). Bounded by the few currencies an org uses.
const formatterCache = new Map<string, Intl.NumberFormat>();
function getFormatter(currency: string, compact: boolean): Intl.NumberFormat {
  const key = `${currency}|${compact ? "c" : "f"}`;
  let f = formatterCache.get(key);
  if (!f) {
    f = new Intl.NumberFormat(
      "en",
      compact
        ? {
            style: "currency",
            currency,
            notation: "compact",
            maximumFractionDigits: 1,
          }
        : {
            style: "currency",
            currency,
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          },
    );
    formatterCache.set(key, f);
  }
  return f;
}

/**
 * The one way to turn an amount into text. Always two decimals, as stored and
 * printed on documents; separators from `numberFormat`.
 */
export function formatMoney(
  amount: number,
  currency: string,
  { compact = false, numberFormat = "eu" }: FormatMoneyOptions = {},
): string {
  const abbreviate =
    compact === "auto" ? Math.abs(amount) >= COMPACT_FROM : compact;
  return localizeSeparators(
    getFormatter(currency, abbreviate).format(amount),
    numberFormat,
  );
}

const plainFormatter = new Intl.NumberFormat("en", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** An amount with two decimals and no symbol, for one whose currency is not known; separators from `numberFormat`. */
export function formatNumber(
  amount: number,
  numberFormat: NumberFormat = "eu",
): string {
  return localizeSeparators(plainFormatter.format(amount), numberFormat);
}

/** A percentage with one decimal ("91.5"), separators from `numberFormat`. */
export function formatPercent(
  value: number,
  numberFormat: NumberFormat = "eu",
): string {
  return localizeSeparators(value.toFixed(1), numberFormat);
}
