import type { CountryProvider } from "@/lib/country";
import { formatMoney } from "@/lib/currency";
import type { SessionContext } from "@/lib/session";
import type { NumberFormat } from "@/lib/validation";
import type { CompanyFormData } from "./company-form";

/** EFKA choices for the form, or null when the country has no tax estimate. */
export function efkaOptions(
  provider: CountryProvider,
  label: (level: number, amount: string) => string,
  /** The stored `user_preferences.number_format`. */
  numberFormat: string,
): { value: string; label: string }[] | null {
  if (!provider.capabilities.taxProjection) return null;
  const categories = provider.socialSecurity?.selfEmployed.categories;
  return (
    categories?.map((c) => ({
      value: String(c.level),
      label: label(
        c.level,
        formatMoney(c.monthly, "EUR", {
          numberFormat: numberFormat as NumberFormat,
        }),
      ),
    })) ?? null
  );
}

/** Stored tax profile as the form's initial values; missing keys read "unset". */
export function taxProfileFormData(
  profile: SessionContext["org"]["taxProfile"],
): Pick<
  CompanyFormData,
  | "entityType"
  | "efkaCategory"
  | "businessStartYear"
  | "formedByConversionOrMerger"
> {
  return {
    entityType: profile.entityType ?? "unset",
    efkaCategory: String(profile.efkaCategory ?? "unset"),
    businessStartYear: String(profile.businessStartYear ?? ""),
    formedByConversionOrMerger: profile.formedByConversionOrMerger
      ? "yes"
      : "no",
  };
}
