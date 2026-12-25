"use client";

import { useTranslations } from "next-intl";
import type { Contact } from "@opentab/db/schema";
import type { TaxOffice } from "@/lib/country";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Field,
  SectionHeading,
  inputClass,
} from "@/components/forms/form-field";
import { isCountrySupportedByAnySource } from "@/lib/business-lookup/registry";
import { detectCountryFromTaxId } from "@/lib/utils";

interface ContactVatSectionProps {
  vatValue: string;
  onVatChange: (value: string) => void;
  lookupPending: boolean;
  onLookup: () => void;
  arGemi: string;
  taxOffice: string;
  onTaxOfficeChange: (value: string) => void;
  /** Tax offices to pick from, or undefined when the country has no list. */
  taxOffices?: TaxOffice[];
  /** The organisation's country: nine bare digits are Greek only in Greece. */
  orgCountryCode?: string | null;
  contact?: Contact;
}

export function ContactVatSection({
  vatValue,
  onVatChange,
  lookupPending,
  onLookup,
  arGemi,
  taxOffice,
  onTaxOfficeChange,
  taxOffices,
  orgCountryCode,
  contact,
}: ContactVatSectionProps) {
  const t = useTranslations("contacts");
  return (
    <section className="bg-surface-container-low rounded-2xl p-6 border border-outline-variant/10 space-y-5">
      <SectionHeading>{t("vatNumber")}</SectionHeading>
      <div className="grid grid-cols-1 gap-5">
        <Field label={t("vatNumber")}>
          <div className="flex gap-2">
            <input
              type="text"
              name="vatNumber"
              className={inputClass}
              placeholder="EL123456789"
              value={vatValue}
              onChange={(e) => onVatChange(e.target.value)}
            />
            {isCountrySupportedByAnySource(
              detectCountryFromTaxId(vatValue.trim(), orgCountryCode),
            ) && (
              <button
                type="button"
                onClick={onLookup}
                disabled={lookupPending}
                className="h-12 px-4 rounded-xl bg-surface-container-high text-on-surface font-label text-sm hover:bg-surface-container-highest transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                {lookupPending ? "..." : t("vatLookup")}
              </button>
            )}
          </div>
        </Field>
        <input
          type="hidden"
          name="countryCode"
          value={contact?.countryCode ?? ""}
        />
        {/* The VAT lookup fills arGemi in the parent; it has no visible field, so it is only mirrored here to be submitted. */}
        <input type="hidden" name="arGemi" value={arGemi} />
        {taxOffices && (
          <Field label={t("taxOffice")}>
            <Select
              value={taxOffice || undefined}
              onValueChange={(v) => onTaxOfficeChange(v)}
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder="---" />
              </SelectTrigger>
              <SelectContent>
                {taxOffices.map((to) => (
                  <SelectItem key={to.code} value={to.name}>
                    {to.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <input type="hidden" name="taxOffice" value={taxOffice} />
          </Field>
        )}
      </div>
    </section>
  );
}
