"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast as notify } from "sonner";
import { isForbidden } from "@/components/forms/is-forbidden";
import type { Contact } from "@opentab/db/schema";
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
}

export function ContactForm({
  contact,
  capabilities,
  taxOffices,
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
      if (result.success && result.data) {
        if (result.data.name) setCompanyValue(result.data.name);
        if (result.data.address) setAddressLine1(result.data.address);
        if (result.data.city) setCity(result.data.city);
        if (result.data.postalCode) setPostalCode(result.data.postalCode);
        if (result.data.taxOffice) setTaxOffice(result.data.taxOffice);
        if (result.data.arGemi) setArGemi(result.data.arGemi);
        setToast({ type: "success", message: t("vatLookupSuccess") });
      } else {
        setToast({
          type: "error",
          message: result.error || t("vatLookupError"),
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
        if (result.success) {
          setToast({ type: "success", message: t("saved") });
          if (!contact) {
            router.push("/contacts");
          }
        } else {
          if (isForbidden(result)) {
            notify.error(tCommon("noPermission"));
          } else {
            const errorMsg =
              result.error && typeof result.error === "object"
                ? Object.values(result.error).flat().join(", ")
                : "Validation failed";
            setToast({ type: "error", message: errorMsg });
          }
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
