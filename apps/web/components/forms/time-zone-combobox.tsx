"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { Combobox } from "@/components/ui/combobox";

interface TimeZoneComboboxProps {
  /** May be "" when nothing is chosen yet. */
  value: string;
  onChange: (zone: string) => void;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  className?: string;
}

/** Every IANA zone the browser knows, plus UTC and the chosen one. */
export function TimeZoneCombobox({
  value,
  onChange,
  ariaLabel,
  ariaDescribedBy,
  className,
}: TimeZoneComboboxProps) {
  const t = useTranslations("common");
  const items = useMemo(() => {
    const zones = new Set(["UTC", ...Intl.supportedValuesOf("timeZone")]);
    if (value) zones.add(value);
    return [...zones].map((zone) => ({
      value: zone,
      label: zone.replaceAll("_", " "),
    }));
  }, [value]);
  return (
    <Combobox<string>
      options={items}
      value={value || undefined}
      onChange={onChange}
      placeholder={t("timeZonePlaceholder")}
      searchPlaceholder={t("timeZoneSearchPlaceholder")}
      emptyText={t("timeZoneEmpty")}
      ariaLabel={ariaLabel}
      ariaDescribedBy={ariaDescribedBy}
      triggerClassName={className}
    />
  );
}
