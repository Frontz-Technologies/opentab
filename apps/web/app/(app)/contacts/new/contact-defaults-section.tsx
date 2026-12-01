"use client";

import { useTranslations } from "next-intl";
import type { Contact } from "@opentab/db/schema";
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

interface ContactDefaultsSectionProps {
  defaultCurrency: string;
  onDefaultCurrencyChange: (value: string) => void;
  defaultLanguage: string;
  onDefaultLanguageChange: (value: string) => void;
  contact?: Contact;
}

export function ContactDefaultsSection({
  defaultCurrency,
  onDefaultCurrencyChange,
  defaultLanguage,
  onDefaultLanguageChange,
  contact,
}: ContactDefaultsSectionProps) {
  const t = useTranslations("contacts");
  return (
    <section className="bg-surface-container-low rounded-2xl p-6 border border-outline-variant/10 space-y-5">
      <SectionHeading>{t("defaults")}</SectionHeading>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <Field label={t("defaultCurrency")}>
          <Select
            value={defaultCurrency || undefined}
            onValueChange={(v) => onDefaultCurrencyChange(v)}
          >
            <SelectTrigger className="w-full">
              <SelectValue placeholder="---" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="EUR">Euro (EUR)</SelectItem>
              <SelectItem value="USD">US Dollar (USD)</SelectItem>
              <SelectItem value="GBP">British Pound (GBP)</SelectItem>
            </SelectContent>
          </Select>
          <input type="hidden" name="defaultCurrency" value={defaultCurrency} />
        </Field>
        <Field label={t("defaultLanguage")}>
          <Select
            value={defaultLanguage || undefined}
            onValueChange={(v) => onDefaultLanguageChange(v)}
          >
            <SelectTrigger className="w-full">
              <SelectValue placeholder="---" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="en">English</SelectItem>
              <SelectItem value="el">Greek</SelectItem>
              <SelectItem value="de">German</SelectItem>
              <SelectItem value="fr">French</SelectItem>
            </SelectContent>
          </Select>
          <input type="hidden" name="defaultLanguage" value={defaultLanguage} />
        </Field>
        <Field label={t("defaultPaymentTerms")}>
          <input
            type="number"
            name="defaultPaymentTerms"
            className={inputClass}
            placeholder="30"
            min="0"
            max="365"
            defaultValue={contact?.defaultPaymentTerms ?? ""}
          />
        </Field>
      </div>
    </section>
  );
}
