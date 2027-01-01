import { localizeSeparators, type NumberFormat } from "@/lib/validation/money";

export interface FormatMoneyOptions {
  /**
   * `true` always abbreviates ("€12.3M"), `"auto"` abbreviates from 10,000 up,
   * `false` (default) never does.
   */
  compact?: boolean | "auto";
  /** Separator convention; defaults to the org-default "eu". */
  numberFormat?: NumberFormat;
  /** A unit price: up to the 6 decimals it is stored with. */
  unitPrice?: boolean;
}

const COMPACT_FROM = 10_000;

// Intl.NumberFormat construction parses locale and currency rules, and money
// grids call it per render, so cache per (currency, compact).
const formatterCache = new Map<string, Intl.NumberFormat>();
function getFormatter(
  currency: string,
  compact: boolean,
  maxDecimals: 2 | 6 = 2,
): Intl.NumberFormat {
  const key = `${currency}|${compact ? "c" : maxDecimals}`;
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
            maximumFractionDigits: maxDecimals,
          },
    );
    formatterCache.set(key, f);
  }
  return f;
}

/**
 * The one way to turn an amount into text. Two decimals, as stored and printed
 * on documents, unless it is a unit price; separators from `numberFormat`.
 */
export function formatMoney(
  amount: number,
  currency: string,
  { compact = false, numberFormat = "eu", unitPrice }: FormatMoneyOptions = {},
): string {
  const abbreviate =
    compact === "auto" ? Math.abs(amount) >= COMPACT_FROM : compact;
  return localizeSeparators(
    getFormatter(currency, abbreviate, unitPrice ? 6 : 2).format(amount),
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

const unitPriceFormatter = new Intl.NumberFormat("en", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

/** A unit price with the two to six decimals it is stored with; separators from `numberFormat`. */
export function formatUnitPrice(
  amount: number,
  numberFormat: NumberFormat = "eu",
): string {
  return localizeSeparators(unitPriceFormatter.format(amount), numberFormat);
}

/** A percentage with one decimal ("91.5"), separators from `numberFormat`. */
export function formatPercent(
  value: number,
  numberFormat: NumberFormat = "eu",
): string {
  return localizeSeparators(value.toFixed(1), numberFormat);
}

const decimalFormatter = new Intl.NumberFormat("en", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 4,
});

/** A quantity or rate without needless zeros ("1.5", "24"), up to four decimals; separators from `numberFormat`. */
export function formatDecimal(
  value: number,
  numberFormat: NumberFormat = "eu",
): string {
  return localizeSeparators(decimalFormatter.format(value), numberFormat);
}

const rateFormatter = new Intl.NumberFormat("en", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 8,
});

/** An exchange rate with up to eight decimals and no needless zeros; separators from `numberFormat`. */
export function formatRate(
  value: string | number,
  numberFormat: NumberFormat = "eu",
): string {
  return localizeSeparators(rateFormatter.format(Number(value)), numberFormat);
}
