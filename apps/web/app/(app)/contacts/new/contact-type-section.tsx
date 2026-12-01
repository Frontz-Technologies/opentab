"use client";

import { useTranslations } from "next-intl";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Field, SectionHeading } from "@/components/forms/form-field";

interface ContactTypeSectionProps {
  type: string;
  onTypeChange: (value: string) => void;
  classification: string;
  onClassificationChange: (value: string) => void;
}

export function ContactTypeSection({
  type,
  onTypeChange,
  classification,
  onClassificationChange,
}: ContactTypeSectionProps) {
  const t = useTranslations("contacts");
  return (
    <section className="bg-surface-container-low rounded-2xl p-6 border border-outline-variant/10 space-y-5">
      <SectionHeading>{t("type")}</SectionHeading>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <Field label={t("type")} required>
          <Select value={type} onValueChange={(v) => onTypeChange(v)}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="client">{t("typeClient")}</SelectItem>
              <SelectItem value="supplier">{t("typeSupplier")}</SelectItem>
              <SelectItem value="both">{t("typeBoth")}</SelectItem>
            </SelectContent>
          </Select>
          <input type="hidden" name="type" value={type} />
        </Field>
        <Field label={t("classification")}>
          <Select
            value={classification}
            onValueChange={(v) => onClassificationChange(v)}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="individual">
                {t("classificationIndividual")}
              </SelectItem>
              <SelectItem value="business">
                {t("classificationBusiness")}
              </SelectItem>
              <SelectItem value="government">
                {t("classificationGovernment")}
              </SelectItem>
            </SelectContent>
          </Select>
          <input type="hidden" name="classification" value={classification} />
        </Field>
      </div>
    </section>
  );
}
