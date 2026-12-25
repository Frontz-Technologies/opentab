"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast as notify } from "sonner";
import { capabilityErrorMessage } from "@/components/forms/capability-error";
import type { ContactWithTaxFields as Contact } from "@/lib/contacts";
import type { VatRate, TaxOffice } from "@/lib/country";
import { RequiredFieldsHint } from "@/components/forms/required-fields-hint";
import { createContact, updateContact, lookupVat } from "../actions";
import { ContactTypeSection } from "./contact-type-section";
import { ContactCompanySection } from "./contact-company-section";
import { ContactVatSection } from "./contact-vat-section";
import { ContactAddressSection } from "./contact-address-section";
import { ContactDefaultsSection } from "./contact-defaults-section";
import { ContactNotesSection } from "./contact-notes-section";

// Treats null and undefined DB values as empty strings for controlled inputs.
function orEmpty(value: string | null | undefined): string {
  return value ?? "";
}

interface ContactFormProps {
  contact?: Contact;
  capabilities: {
    taxOfficeList: boolean;
    eInvoicing: boolean;
    taxProjection: boolean;
    vatReport: boolean;
    expenseClassification: boolean;
  };
  taxOffices?: TaxOffice[];
  vatRates: VatRate[];
  orgCountryCode?: string | null;
}

export function ContactForm({
  contact,
  capabilities,
  taxOffices,
  orgCountryCode,
}: ContactFormProps) {
  const t = useTranslations("contacts");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [lookupPending, setLookupPending] = useState(false);
  const [toast, setToast] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [vatValue, setVatValue] = useState(orEmpty(contact?.vatNumber));
  const [companyValue, setCompanyValue] = useState(orEmpty(contact?.company));
  const [addressLine1, setAddressLine1] = useState(
    orEmpty(contact?.addressLine1),
  );
  const [city, setCity] = useState(orEmpty(contact?.city));
  const [postalCode, setPostalCode] = useState(orEmpty(contact?.postalCode));
  const [taxOffice, setTaxOffice] = useState(orEmpty(contact?.taxOffice));
  const [type, setType] = useState<string>(contact?.type ?? "client");
  const [classification, setClassification] = useState<string>(
    contact?.classification ?? "business",
  );
  const [defaultCurrency, setDefaultCurrency] = useState<string>(
    orEmpty(contact?.defaultCurrency),
  );
  const [defaultLanguage, setDefaultLanguage] = useState<string>(
    orEmpty(contact?.defaultLanguage),
  );
  const [arGemi, setArGemi] = useState<string>(orEmpty(contact?.arGemi));

  async function handleLookup() {
    if (!vatValue.trim()) return;
    setLookupPending(true);
    try {
      const result = await lookupVat(vatValue);
      if (result.ok) {
        const { company } = result.data;
        if (company.name) setCompanyValue(company.name);
        if (company.address) setAddressLine1(company.address);
        if (company.city) setCity(company.city);
        if (company.postalCode) setPostalCode(company.postalCode);
        if (company.taxOffice) setTaxOffice(company.taxOffice);
        if (company.arGemi) setArGemi(company.arGemi);
        setToast({ type: "success", message: t("vatLookupSuccess") });
      } else {
        setToast({
          type: "error",
          message:
            result.error.code === "not_found"
              ? t("vatLookupError")
              : capabilityErrorMessage(result.error, tCommon),
        });
      }
    } catch {
      setToast({ type: "error", message: t("vatLookupError") });
    }
    setLookupPending(false);
    setTimeout(() => setToast(null), 4000);
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    startTransition(async () => {
      try {
        const result = contact
          ? await updateContact(contact.id, formData)
          : await createContact(formData);
        if (result.ok) {
          setToast({ type: "success", message: t("saved") });
          if (!contact) {
            router.push("/contacts");
          }
        } else if (result.error.code === "forbidden") {
          notify.error(tCommon("noPermission"));
        } else {
          setToast({
            type: "error",
            message: capabilityErrorMessage(result.error, tCommon),
          });
        }
      } catch {
        setToast({ type: "error", message: "Failed to save contact" });
      }
      setTimeout(() => setToast(null), 4000);
    });
  }

  return (
    <>
      {toast && (
        <div
          className={`mb-6 px-4 py-3 rounded-xl text-sm font-medium ${
            toast.type === "success"
              ? "bg-primary/10 text-primary"
              : "bg-destructive/10 text-destructive"
          }`}
        >
          {toast.message}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-10">
        <ContactTypeSection
          type={type}
          onTypeChange={setType}
          classification={classification}
          onClassificationChange={setClassification}
        />
        <ContactCompanySection
          companyValue={companyValue}
          onCompanyChange={setCompanyValue}
          contact={contact}
        />
        <ContactVatSection
          vatValue={vatValue}
          onVatChange={setVatValue}
          lookupPending={lookupPending}
          onLookup={handleLookup}
          arGemi={arGemi}
          taxOffice={taxOffice}
          onTaxOfficeChange={setTaxOffice}
          taxOffices={capabilities.taxOfficeList ? taxOffices : undefined}
          orgCountryCode={orgCountryCode}
          contact={contact}
        />
        <ContactAddressSection
          addressLine1={addressLine1}
          onAddressLine1Change={setAddressLine1}
          city={city}
          onCityChange={setCity}
          postalCode={postalCode}
          onPostalCodeChange={setPostalCode}
          contact={contact}
        />
        <ContactDefaultsSection
          defaultCurrency={defaultCurrency}
          onDefaultCurrencyChange={setDefaultCurrency}
          defaultLanguage={defaultLanguage}
          onDefaultLanguageChange={setDefaultLanguage}
          contact={contact}
        />
        <ContactNotesSection contact={contact} />

        <RequiredFieldsHint />
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={isPending}
            className="h-12 px-8 rounded-xl btn-gradient text-on-primary font-bold text-sm transition-transform active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isPending
              ? tCommon("saving")
              : contact
                ? tCommon("save")
                : t("addContact")}
          </button>
        </div>
      </form>
    </>
  );
}
