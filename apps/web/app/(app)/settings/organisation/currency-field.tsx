"use client";

import { useTranslations } from "next-intl";
import { CurrencyCombobox } from "@/components/ui/currency-combobox";
import type { SupportedCurrencyCode } from "@/lib/currency";
import { Field } from "@/components/forms/form-field";

/**
 * The company currency; fixed, with the reason under it, once records exist.
 */
export function CurrencyField({
  value,
  onChange,
  locked,
}: {
  value: string;
  onChange: (value: string) => void;
  locked: boolean;
}) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");

  return (
    <Field label={t("defaultCurrency")}>
      <CurrencyCombobox
        value={value as SupportedCurrencyCode}
        onChange={onChange}
        name="defaultCurrency"
        defaultCurrency={value as SupportedCurrencyCode}
        disabled={locked}
        ariaDescribedBy={locked ? "currency-locked-reason" : undefined}
      />
      {locked && (
        <p
          id="currency-locked-reason"
          className="text-xs text-on-surface-variant"
        >
          {tCommon("capabilityErrors.currencyLocked")}
        </p>
      )}
    </Field>
  );
}
