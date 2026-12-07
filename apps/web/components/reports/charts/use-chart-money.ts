"use client";

import { formatMoney } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";

/**
 * Money text for the charts: the organisation's currency and the user's
 * number format. `axis` shortens large amounts to fit a tick.
 */
export function useChartMoney(currency: string) {
  const numberFormat = useNumberFormat();
  return {
    full: (n: number) => formatMoney(n, currency, { numberFormat }),
    axis: (n: number) =>
      formatMoney(n, currency, { compact: "auto", numberFormat }),
  };
}
