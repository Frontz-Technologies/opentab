import type { SupportedCurrencyCode } from "@/lib/currency";

/** ECB publishes daily rates against EUR, so all cross-rates go through it. */
export const FX_PIVOT: SupportedCurrencyCode = "EUR";
