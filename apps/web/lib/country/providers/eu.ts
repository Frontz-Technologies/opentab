import type { CountryProvider } from "@opentab/country-kit";
import { euStandardVatRate } from "@opentab/country-kit";
import { internationalProvider } from "./international";

/** Fallback provider for EU countries without a package: standard VAT rate only. */
export function euProvider(code: string): CountryProvider | undefined {
  const rate = euStandardVatRate(code, new Date().getUTCFullYear());
  if (rate === null) return undefined;
  return {
    ...internationalProvider,
    code,
    name: new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code,
    vatRates: [
      { rate, label: `Standard (${rate}%)`, isDefault: true },
      { rate: 0, label: "No VAT (0%)", isDefault: false },
    ],
    getDefaultVatRate: () => rate,
  };
}
