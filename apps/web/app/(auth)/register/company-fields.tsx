"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { suggestedCurrency, type SupportedCurrencyCode } from "@/lib/currency";
import { Label } from "@/components/ui/label";
import { CountryCombobox } from "@/components/forms/country-combobox";
import { TimeZoneCombobox } from "@/components/forms/time-zone-combobox";
import { CurrencyCombobox } from "@/components/ui/currency-combobox";

export interface CompanyFieldsValue {
  country: string;
  currency: SupportedCurrencyCode | "";
  timeZone: string;
}

interface CompanyFieldsProps {
  value: CompanyFieldsValue;
  onChange: (value: CompanyFieldsValue) => void;
  className: string;
}

/** Country, books currency and time zone; the country only suggests a currency. */
export function CompanyFields({
  value,
  onChange,
  className,
}: CompanyFieldsProps) {
  const t = useTranslations("auth");
  // Once the person has picked a currency, the country never touches it.
  const [currencyPicked, setCurrencyPicked] = useState(false);

  return (
    <>
      <div className="space-y-2">
        <Label className="text-on-surface-variant">
          {t("businessCountry")}
        </Label>
        <CountryCombobox
          value={value.country}
          onChange={(country) =>
            onChange({
              ...value,
              country,
              currency: currencyPicked
                ? value.currency
                : (suggestedCurrency(country) ?? ""),
            })
          }
          ariaLabel={t("businessCountry")}
          className={className}
        />
      </div>

      <div className="space-y-2">
        <Label className="text-on-surface-variant">{t("booksCurrency")}</Label>
        <CurrencyCombobox
          value={value.currency || undefined}
          onChange={(currency) => {
            setCurrencyPicked(true);
            onChange({ ...value, currency });
          }}
          ariaLabel={t("booksCurrency")}
          ariaDescribedBy="books-currency-hint"
          className={className}
        />
        <p
          id="books-currency-hint"
          className="text-xs text-on-surface-variant/60"
        >
          {t("booksCurrencyHint")}
        </p>
      </div>

      <div className="space-y-2">
        <Label className="text-on-surface-variant">{t("timeZone")}</Label>
        <TimeZoneCombobox
          value={value.timeZone}
          onChange={(timeZone) => onChange({ ...value, timeZone })}
          ariaLabel={t("timeZone")}
          ariaDescribedBy="time-zone-hint"
          className={className}
        />
        <p id="time-zone-hint" className="text-xs text-on-surface-variant/60">
          {t("timeZoneHint")}
        </p>
      </div>
    </>
  );
}
