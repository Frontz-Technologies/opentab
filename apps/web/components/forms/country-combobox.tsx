"use client";

import { useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { COUNTRY_CODES } from "@/lib/country/iso-codes";

interface CountryComboboxProps {
  /** May be "" when nothing is chosen yet. */
  value: string;
  onChange: (code: string) => void;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  /** Optional name to mirror via a hidden <input> for FormData round-trip. */
  name?: string;
  className?: string;
}

/** Every country, named and sorted in the page's language. */
export function CountryCombobox({
  value,
  onChange,
  ariaLabel,
  ariaDescribedBy,
  name,
  className,
}: CountryComboboxProps) {
  const t = useTranslations("common");
  const locale = useLocale();
  const items = useMemo<ComboboxOption<string>[]>(() => {
    const displayNames = new Intl.DisplayNames([locale], { type: "region" });
    return COUNTRY_CODES.map((code) => ({
      value: code,
      label: displayNames.of(code) ?? code,
    })).sort((a, b) => a.label.localeCompare(b.label, locale));
  }, [locale]);
  return (
    <>
      {name ? <input type="hidden" name={name} value={value} /> : null}
      <Combobox<string>
        options={items}
        value={value || undefined}
        onChange={onChange}
        placeholder={t("countryPlaceholder")}
        searchPlaceholder={t("countrySearchPlaceholder")}
        emptyText={t("countryEmpty")}
        ariaLabel={ariaLabel}
        ariaDescribedBy={ariaDescribedBy}
        triggerClassName={className}
      />
    </>
  );
}
