"use client";

import { useTranslations } from "next-intl";
import type { Contact } from "@opentab/db/schema";
import {
  Field,
  SectionHeading,
  inputClass,
} from "@/components/forms/form-field";

interface ContactAddressSectionProps {
  addressLine1: string;
  onAddressLine1Change: (value: string) => void;
  city: string;
  onCityChange: (value: string) => void;
  postalCode: string;
  onPostalCodeChange: (value: string) => void;
  contact?: Contact;
}

export function ContactAddressSection({
  addressLine1,
  onAddressLine1Change,
  city,
  onCityChange,
  postalCode,
  onPostalCodeChange,
  contact,
}: ContactAddressSectionProps) {
  const t = useTranslations("contacts");
  return (
    <section className="bg-surface-container-low rounded-2xl p-6 border border-outline-variant/10 space-y-5">
      <SectionHeading>{t("address")}</SectionHeading>
      <div className="grid grid-cols-1 gap-5">
        <Field label={t("addressLine1")}>
          <input
            type="text"
            name="addressLine1"
            className={inputClass}
            placeholder="123 Main Street"
            value={addressLine1}
            onChange={(e) => onAddressLine1Change(e.target.value)}
          />
        </Field>
        <Field label={t("addressLine2")}>
          <input
            type="text"
            name="addressLine2"
            className={inputClass}
            placeholder="Suite 100 (optional)"
            defaultValue={contact?.addressLine2 ?? ""}
          />
        </Field>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <Field label={t("city")}>
            <input
              type="text"
              name="city"
              className={inputClass}
              placeholder="Athens"
              value={city}
              onChange={(e) => onCityChange(e.target.value)}
            />
          </Field>
          <Field label={t("postalCode")}>
            <input
              type="text"
              name="postalCode"
              className={inputClass}
              placeholder="10431"
              value={postalCode}
              onChange={(e) => onPostalCodeChange(e.target.value)}
            />
          </Field>
          <Field label={t("region")}>
            <input
              type="text"
              name="region"
              className={inputClass}
              placeholder="Attica"
              defaultValue={contact?.region ?? ""}
            />
          </Field>
        </div>
      </div>
    </section>
  );
}
