"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ImageIcon } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Combobox } from "@/components/ui/combobox";
import { CurrencyCombobox } from "@/components/ui/currency-combobox";
import type { SupportedCurrencyCode } from "@/lib/currency";
import { detectCountryFromTaxId } from "@/lib/utils";
import {
  Field,
  SectionHeading,
  inputClass,
} from "@/components/forms/form-field";
import { capabilityErrorMessage } from "@/components/forms/capability-error";
import { updateCompanySettings } from "./actions";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const EU_COUNTRIES = [
  { code: "GR", name: "Greece" },
  { code: "AT", name: "Austria" },
  { code: "BE", name: "Belgium" },
  { code: "BG", name: "Bulgaria" },
  { code: "HR", name: "Croatia" },
  { code: "CY", name: "Cyprus" },
  { code: "CZ", name: "Czech Republic" },
  { code: "DK", name: "Denmark" },
  { code: "EE", name: "Estonia" },
  { code: "FI", name: "Finland" },
  { code: "FR", name: "France" },
  { code: "DE", name: "Germany" },
  { code: "HU", name: "Hungary" },
  { code: "IE", name: "Ireland" },
  { code: "IT", name: "Italy" },
  { code: "LV", name: "Latvia" },
  { code: "LT", name: "Lithuania" },
  { code: "LU", name: "Luxembourg" },
  { code: "MT", name: "Malta" },
  { code: "NL", name: "Netherlands" },
  { code: "PL", name: "Poland" },
  { code: "PT", name: "Portugal" },
  { code: "RO", name: "Romania" },
  { code: "SK", name: "Slovakia" },
  { code: "SI", name: "Slovenia" },
  { code: "ES", name: "Spain" },
  { code: "SE", name: "Sweden" },
];

const selectClass =
  "w-full bg-surface-container-lowest border-none rounded-xl px-4 h-12 text-sm text-on-surface focus:outline-none focus:bg-surface-container-high transition-colors appearance-none cursor-pointer";

export interface CompanyFormData {
  name: string;
  defaultCurrency: string;
  fiscalYearStart: number;
  taxId: string;
  taxAuthority: string;
  country: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  postalCode: string;
  region: string;
  phone: string;
  email: string;
  vatStatus: "auto" | "yes" | "no";
  vatPeriod: "unset" | "monthly" | "quarterly";
  entityType: "unset" | "freelancer" | "oe" | "ee" | "ike" | "epe" | "ae";
  efkaCategory: string;
  /** Calendar year as digits, "" when not set. */
  businessStartYear: string;
  formedByConversionOrMerger: "no" | "yes";
}

interface CompanyFormProps {
  initialData: CompanyFormData;
  /** Set only for countries that have a tax estimate; hides the section if null. */
  efkaOptions: { value: string; label: string }[] | null;
  /** True once the company has documents or expenses: the currency is then fixed. */
  currencyLocked: boolean;
}

export function CompanyForm({
  initialData,
  efkaOptions,
  currencyLocked,
}: CompanyFormProps) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");
  const [isPending, startTransition] = useTransition();
  const [detectedCountry, setDetectedCountry] = useState<string | null>(
    initialData.country || null,
  );
  const [defaultCurrency, setDefaultCurrency] = useState<string>(
    initialData.defaultCurrency,
  );
  const [fiscalYearStart, setFiscalYearStart] = useState<string>(
    String(initialData.fiscalYearStart),
  );
  const [vatStatus, setVatStatus] = useState<string>(initialData.vatStatus);
  const [vatPeriod, setVatPeriod] = useState<string>(initialData.vatPeriod);
  const [entityType, setEntityType] = useState<string>(initialData.entityType);
  const [efkaCategory, setEfkaCategory] = useState<string>(
    initialData.efkaCategory,
  );
  const [businessStartYear, setBusinessStartYear] = useState<string>(
    initialData.businessStartYear,
  );
  const [conversionOrMerger, setConversionOrMerger] = useState<string>(
    initialData.formedByConversionOrMerger,
  );

  const isFreelancer = entityType === "freelancer";

  function handleTaxIdBlur(e: React.FocusEvent<HTMLInputElement>) {
    const value = e.target.value;
    const country = detectCountryFromTaxId(value, detectedCountry);
    // An empty or unrecognised tax ID keeps the country already chosen.
    if (country) setDetectedCountry(country);
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    startTransition(async () => {
      try {
        const result = await updateCompanySettings(formData);
        if (result.ok) toast.success(t("saved"));
        else
          toast.error(
            result.error.code === "invalid_input" ||
              result.error.code === "forbidden"
              ? capabilityErrorMessage(result.error, tCommon)
              : t("saveFailed"),
          );
      } catch {
        toast.error(t("saveFailed"));
      }
    });
  }

  return (
    <>
      <form onSubmit={handleSubmit} className="space-y-10">
        {/* Company Info */}
        <section className="bg-surface-container-low rounded-2xl p-6 border border-outline-variant/10 space-y-5">
          <SectionHeading>{t("companyInfo")}</SectionHeading>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <Field label={t("companyName")}>
              <input
                type="text"
                name="name"
                className={inputClass}
                placeholder="Acme Ltd."
                defaultValue={initialData.name}
                required
              />
            </Field>
            <Field label={t("defaultCurrency")}>
              <CurrencyCombobox
                value={defaultCurrency as SupportedCurrencyCode}
                onChange={(v) => setDefaultCurrency(v)}
                name="defaultCurrency"
                defaultCurrency={defaultCurrency as SupportedCurrencyCode}
                disabled={currencyLocked}
                ariaDescribedBy={
                  currencyLocked ? "currency-locked-reason" : undefined
                }
              />
              {currencyLocked && (
                <p
                  id="currency-locked-reason"
                  className="text-xs text-on-surface-variant"
                >
                  {tCommon("capabilityErrors.currencyLocked")}
                </p>
              )}
            </Field>
            <Field label={t("fiscalYearStart")}>
              <Select
                value={fiscalYearStart}
                onValueChange={(v) => setFiscalYearStart(v)}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MONTHS.map((month, index) => (
                    <SelectItem key={index + 1} value={String(index + 1)}>
                      {month}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <input
                type="hidden"
                name="fiscalYearStart"
                value={fiscalYearStart}
              />
            </Field>
          </div>
        </section>

        {/* Tax Info */}
        <section className="bg-surface-container-low rounded-2xl p-6 border border-outline-variant/10 space-y-5">
          <SectionHeading>{t("taxInfo")}</SectionHeading>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <Field
              label={t("taxId")}
              hint={
                detectedCountry
                  ? `Detected country: ${EU_COUNTRIES.find((c) => c.code === detectedCountry)?.name ?? detectedCountry}`
                  : "Enter your VAT number (e.g. EL123456789 or 123456789)"
              }
            >
              <input
                type="text"
                name="taxId"
                className={inputClass}
                placeholder="EL123456789"
                defaultValue={initialData.taxId}
                onBlur={handleTaxIdBlur}
              />
            </Field>
            <Field label={t("taxAuthority")}>
              <input
                type="text"
                name="taxAuthority"
                className={inputClass}
                placeholder="e.g. AADE"
                defaultValue={initialData.taxAuthority}
              />
            </Field>
            <Field label={t("vatStatus")} hint={t("vatStatusHelp")}>
              <Select value={vatStatus} onValueChange={(v) => setVatStatus(v)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">{t("vatStatusAuto")}</SelectItem>
                  <SelectItem value="yes">{t("vatStatusYes")}</SelectItem>
                  <SelectItem value="no">{t("vatStatusNo")}</SelectItem>
                </SelectContent>
              </Select>
              <input type="hidden" name="vatStatus" value={vatStatus} />
            </Field>
            <Field label={t("vatPeriod")} hint={t("vatPeriodHelp")}>
              <Select value={vatPeriod} onValueChange={(v) => setVatPeriod(v)}>
                <SelectTrigger className="w-full" data-testid="vat-period">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="unset">{t("vatPeriodUnset")}</SelectItem>
                  <SelectItem value="monthly">
                    {t("vatPeriodMonthly")}
                  </SelectItem>
                  <SelectItem value="quarterly">
                    {t("vatPeriodQuarterly")}
                  </SelectItem>
                </SelectContent>
              </Select>
              {/* Sent only when changed in this tab, so a save from an older
                  tab cannot undo another tab's saved value. */}
              {vatPeriod !== initialData.vatPeriod && (
                <input type="hidden" name="vatPeriod" value={vatPeriod} />
              )}
            </Field>
          </div>
        </section>

        {efkaOptions && (
          <section className="bg-surface-container-low rounded-2xl p-6 border border-outline-variant/10 space-y-5">
            <SectionHeading>{t("taxProfile")}</SectionHeading>
            <p className="text-sm text-on-surface-variant">
              {t("taxProfileHelp")}
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <Field label={t("entityType")}>
                <Select
                  value={entityType}
                  onValueChange={(v) => setEntityType(v)}
                >
                  <SelectTrigger className="w-full" data-testid="entity-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unset">{t("notSet")}</SelectItem>
                    <SelectItem value="freelancer">
                      {t("entityFreelancer")}
                    </SelectItem>
                    <SelectItem value="oe">{t("entityOe")}</SelectItem>
                    <SelectItem value="ee">{t("entityEe")}</SelectItem>
                    <SelectItem value="ike">{t("entityIke")}</SelectItem>
                    <SelectItem value="epe">{t("entityEpe")}</SelectItem>
                    <SelectItem value="ae">{t("entityAe")}</SelectItem>
                  </SelectContent>
                </Select>
                {entityType !== initialData.entityType && (
                  <input type="hidden" name="entityType" value={entityType} />
                )}
              </Field>
              <Field label={t("efkaCategory")} hint={t("efkaCategoryHelp")}>
                <Select
                  value={efkaCategory}
                  onValueChange={(v) => setEfkaCategory(v)}
                >
                  <SelectTrigger className="w-full" data-testid="efka-category">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unset">{t("notSet")}</SelectItem>
                    {efkaOptions.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {efkaCategory !== initialData.efkaCategory && (
                  <input
                    type="hidden"
                    name="efkaCategory"
                    value={efkaCategory}
                  />
                )}
              </Field>
              <Field
                label={t(
                  isFreelancer
                    ? "businessStartYearFreelancer"
                    : "businessStartYear",
                )}
                hint={t(
                  isFreelancer
                    ? "businessStartYearFreelancerHelp"
                    : "businessStartYearHelp",
                )}
              >
                <input
                  type="text"
                  inputMode="numeric"
                  className={inputClass}
                  data-testid="business-start-year"
                  value={businessStartYear}
                  onChange={(e) => setBusinessStartYear(e.target.value)}
                />
                {businessStartYear !== initialData.businessStartYear && (
                  <input
                    type="hidden"
                    name="businessStartYear"
                    value={businessStartYear}
                  />
                )}
                {entityType !== "unset" && businessStartYear.trim() === "" && (
                  <p
                    className="mt-1 text-xs text-on-surface-variant"
                    data-testid="business-start-year-missing"
                  >
                    {t("businessStartYearMissing")}
                  </p>
                )}
              </Field>
              {entityType !== "unset" && entityType !== "freelancer" && (
                <Field
                  label={t("formedByConversionOrMerger")}
                  hint={t("formedByConversionOrMergerHelp")}
                >
                  <Select
                    value={conversionOrMerger}
                    onValueChange={(v) => setConversionOrMerger(v)}
                  >
                    <SelectTrigger
                      className="w-full"
                      data-testid="conversion-or-merger"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="no">{t("no")}</SelectItem>
                      <SelectItem value="yes">{t("yes")}</SelectItem>
                    </SelectContent>
                  </Select>
                  {conversionOrMerger !==
                    initialData.formedByConversionOrMerger && (
                    <input
                      type="hidden"
                      name="formedByConversionOrMerger"
                      value={conversionOrMerger}
                    />
                  )}
                </Field>
              )}
            </div>
          </section>
        )}

        {/* Address */}
        <section className="bg-surface-container-low rounded-2xl p-6 border border-outline-variant/10 space-y-5">
          <SectionHeading>{t("address")}</SectionHeading>
          <div className="grid grid-cols-1 gap-5">
            <Field label={t("country")}>
              <Combobox
                options={EU_COUNTRIES.map((c) => ({
                  value: c.code,
                  label: c.name,
                }))}
                value={detectedCountry ?? undefined}
                onChange={(code) => setDetectedCountry(code || null)}
                placeholder={t("selectCountry")}
                searchPlaceholder={t("searchCountry")}
                ariaLabel={t("country")}
              />
              <input
                type="hidden"
                name="country"
                value={detectedCountry ?? ""}
              />
            </Field>
            <Field label={t("addressLine1")}>
              <input
                type="text"
                name="addressLine1"
                className={inputClass}
                placeholder="123 Main Street"
                defaultValue={initialData.addressLine1}
              />
            </Field>
            <Field label={t("addressLine2")}>
              <input
                type="text"
                name="addressLine2"
                className={inputClass}
                placeholder="Suite 100 (optional)"
                defaultValue={initialData.addressLine2}
              />
            </Field>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <Field label={t("city")}>
                <input
                  type="text"
                  name="city"
                  className={inputClass}
                  placeholder="Athens"
                  defaultValue={initialData.city}
                />
              </Field>
              <Field label={t("postalCode")}>
                <input
                  type="text"
                  name="postalCode"
                  className={inputClass}
                  placeholder="10431"
                  defaultValue={initialData.postalCode}
                />
              </Field>
              <Field label={t("region")}>
                <input
                  type="text"
                  name="region"
                  className={inputClass}
                  placeholder="Attica"
                  defaultValue={initialData.region}
                />
              </Field>
            </div>
          </div>
        </section>

        {/* Contact */}
        <section className="bg-surface-container-low rounded-2xl p-6 border border-outline-variant/10 space-y-5">
          <SectionHeading>{t("contact")}</SectionHeading>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <Field label={t("phone")}>
              <input
                type="tel"
                name="phone"
                className={inputClass}
                placeholder="+30 210 0000000"
                defaultValue={initialData.phone}
              />
            </Field>
            <Field label={t("email")}>
              <input
                type="email"
                name="email"
                className={inputClass}
                placeholder="contact@acme.com"
                defaultValue={initialData.email}
              />
            </Field>
          </div>
        </section>

        {/* Branding */}
        <section className="bg-surface-container-low rounded-2xl p-6 border border-outline-variant/10">
          <SectionHeading>{t("branding")}</SectionHeading>
          <div className="flex flex-col items-center justify-center min-h-[120px] rounded-xl bg-surface-container-lowest text-on-surface/30 gap-2">
            <ImageIcon className="h-8 w-8" />
            <p className="text-sm font-medium">{t("logoPlaceholder")}</p>
          </div>
        </section>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={isPending}
            className="h-12 px-8 rounded-xl btn-gradient text-on-primary font-bold text-sm transition-transform active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isPending ? "Saving…" : tCommon("save")}
          </button>
        </div>
      </form>
    </>
  );
}
