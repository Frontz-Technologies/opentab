"use client";

import { useTranslations } from "next-intl";
import type { Contact } from "@opentab/db/schema";
import {
  Field,
  SectionHeading,
  inputClass,
} from "@/components/forms/form-field";

interface ContactCompanySectionProps {
  companyValue: string;
  onCompanyChange: (value: string) => void;
  contact?: Contact;
}

export function ContactCompanySection({
  companyValue,
  onCompanyChange,
  contact,
}: ContactCompanySectionProps) {
  const t = useTranslations("contacts");
  return (
    <section className="bg-surface-container-low rounded-2xl p-6 border border-outline-variant/10 space-y-5">
      <SectionHeading>{t("company")}</SectionHeading>
      <div className="grid grid-cols-1 gap-5">
        <Field label={t("company")} required>
          <input
            type="text"
            name="company"
            className={inputClass}
            placeholder="Acme Corp"
            value={companyValue}
            onChange={(e) => onCompanyChange(e.target.value)}
          />
        </Field>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <Field label={t("firstName")}>
            <input
              type="text"
              name="firstName"
              className={inputClass}
              placeholder="John"
              defaultValue={contact?.firstName ?? ""}
            />
          </Field>
          <Field label={t("lastName")}>
            <input
              type="text"
              name="lastName"
              className={inputClass}
              placeholder="Doe"
              defaultValue={contact?.lastName ?? ""}
            />
          </Field>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <Field label={t("email")}>
            <input
              type="email"
              name="email"
              className={inputClass}
              placeholder="contact@example.com"
              defaultValue={contact?.email ?? ""}
            />
          </Field>
          <Field label={t("phone")}>
            <input
              type="tel"
              name="phone"
              className={inputClass}
              placeholder="+30 210 0000000"
              defaultValue={contact?.phone ?? ""}
            />
          </Field>
        </div>
      </div>
    </section>
  );
}
