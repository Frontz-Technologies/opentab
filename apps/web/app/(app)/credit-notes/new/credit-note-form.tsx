"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import type { Invoice } from "@opentab/db/schema";
import { Button } from "@/components/ui/button";
import { isForbidden } from "@/components/forms/is-forbidden";
import { Input } from "@/components/ui/input";
import { CurrencyCombobox } from "@/components/ui/currency-combobox";
import type { SupportedCurrencyCode } from "@/lib/currency";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CREDIT_NOTE_REASON } from "@opentab/db/schema";
import {
  LineItemsBuilder,
  createEmptyItem,
  useFocusFirstInvalid,
  type LineItem,
} from "@/components/invoicing/line-items-builder";
import { EmptyEntityHint } from "@/components/forms/empty-entity-hint";
import { DateField } from "@/components/forms/date-field";
import { lineFormErrors } from "@/lib/entities/document-amounts";
import { EXTERNAL_INVOICE_CODE } from "@/lib/config";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { createCreditNote } from "../actions";
import { creditRefusalMessage } from "../credit-refusal";

interface ContactRow {
  id: string;
  displayName: string;
  email: string | null;
  vatNumber: string | null;
}

interface CreditNoteFormProps {
  contacts: ContactRow[];
  defaultCurrency: string;
  prefilledInvoice: Invoice | null;
  /** The rate the first line starts with: empty when nothing says which. */
  startRate: string;
  /** Org-local calendar day, from the server. */
  today: string;
}

export function CreditNoteForm({
  contacts,
  defaultCurrency,
  prefilledInvoice,
  startRate,
  today,
}: CreditNoteFormProps) {
  const t = useTranslations("creditNotes");
  const tInv = useTranslations("invoices");
  const tLine = useTranslations("lineItems");
  const numberFormat = useNumberFormat();
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [contactId, setContactId] = useState<string>(
    prefilledInvoice?.contactId ?? contacts[0]?.id ?? "",
  );
  const [issueDate, setIssueDate] = useState(today);
  const [currencyCode, setCurrencyCode] = useState(
    prefilledInvoice?.currencyCode ?? defaultCurrency,
  );
  const [reason, setReason] = useState<string>(CREDIT_NOTE_REASON.RETURN);
  const [reasonNote, setReasonNote] = useState("");
  const [items, setItems] = useState<LineItem[]>(() => [
    createEmptyItem(0, startRate),
  ]);
  const [attempts, setAttempts] = useState(0);
  const lineErrors = lineFormErrors({ items, usesInclusiveTax: false });
  const root = useRef<HTMLFormElement>(null);
  useFocusFirstInvalid(root, attempts);

  const selectedContact = contacts.find((c) => c.id === contactId);

  const [rateInfo, setRateInfo] = useState<{
    rate: number;
    effectiveDate: string;
    staleFallback: boolean;
  } | null>(null);

  useEffect(() => {
    if (currencyCode === defaultCurrency || !issueDate) {
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const r = await fetch(
          `/api/fx/preview?date=${encodeURIComponent(issueDate)}&from=${encodeURIComponent(currencyCode)}&to=${encodeURIComponent(defaultCurrency)}`,
          { signal: ctrl.signal },
        );
        if (r.ok) setRateInfo(await r.json());
        else setRateInfo(null);
      } catch {
        setRateInfo(null);
      }
    }, 300);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [currencyCode, issueDate, defaultCurrency]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedContact) {
      toast.error(t("validationFailed"));
      return;
    }
    if (items.length === 0) {
      toast.error(tInv("itemRequired"));
      return;
    }
    setAttempts((n) => n + 1);
    if (!issueDate || lineErrors) {
      toast.error(tLine("fixHighlighted"));
      return;
    }
    const formData = new FormData();
    formData.set("contactId", contactId);
    if (prefilledInvoice) formData.set("invoiceId", prefilledInvoice.id);
    formData.set("issueDate", issueDate);
    formData.set("currencyCode", currencyCode);
    formData.set("usesInclusiveTax", "false");
    formData.set("contactName", selectedContact.displayName);
    formData.set("contactEmail", selectedContact.email ?? "");
    formData.set("contactVatNumber", selectedContact.vatNumber ?? "");
    formData.set("reason", reason);
    formData.set("reasonNote", reasonNote);
    formData.set("items", JSON.stringify(items));

    startTransition(async () => {
      try {
        const result = await createCreditNote(formData);
        if (isForbidden(result)) {
          toast.error(tCommon("noPermission"));
          return;
        }
        const refusal = result.success
          ? null
          : creditRefusalMessage(t, result.error, currencyCode, numberFormat);
        if (result.success && result.creditNote) {
          toast.success(t("created"));
          router.push(`/credit-notes/${result.creditNote.id}`);
        } else if (
          !result.success &&
          result.error &&
          typeof result.error === "object" &&
          "_" in result.error &&
          result.error._?.includes(EXTERNAL_INVOICE_CODE)
        ) {
          toast.error(tCommon("externalInvoiceRefused"));
        } else if (refusal) {
          toast.error(refusal);
        } else {
          toast.error(t("validationFailed"));
        }
      } catch (err) {
        if (err instanceof Error && /no rate available/i.test(err.message)) {
          toast.error(tCommon("rateUnavailable", { currency: currencyCode }));
          return;
        }
        throw err;
      }
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      ref={root}
      className="space-y-6 bg-surface-container rounded-xl p-6"
    >
      {prefilledInvoice && (
        <p className="text-sm text-on-surface-variant">
          {t("creditingInvoice")}:{" "}
          <span className="font-mono">
            {prefilledInvoice.invoiceNumber ?? prefilledInvoice.id.slice(0, 8)}
          </span>
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label
            htmlFor="cn-contactId"
            className="block text-sm font-label text-on-surface mb-1"
          >
            {t("client")}
          </label>
          {contacts.length === 0 ? (
            <EmptyEntityHint
              message={t("noClientsYet")}
              ctaLabel={t("createContact")}
              ctaHref="/contacts/new"
            />
          ) : (
            <Select
              value={contactId || undefined}
              onValueChange={(v) => setContactId(v)}
              disabled={!!prefilledInvoice}
            >
              <SelectTrigger id="cn-contactId" className="w-full">
                <SelectValue placeholder={t("selectClient")} />
              </SelectTrigger>
              <SelectContent>
                {contacts.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
        <div>
          <label
            htmlFor="cn-issueDate"
            className="block text-sm font-label text-on-surface mb-1"
          >
            {t("issueDate")}
          </label>
          <DateField
            value={issueDate}
            onChange={setIssueDate}
            label={t("issueDate")}
            name="issueDate"
            error={
              attempts > 0 && !issueDate ? tInv("issueDateRequired") : undefined
            }
            errorId="issue-date-error"
          />
        </div>
        <div>
          <label className="block text-sm font-label text-on-surface mb-1">
            {tCommon("currencyPlaceholder")}
          </label>
          <CurrencyCombobox
            value={currencyCode as SupportedCurrencyCode}
            onChange={(v) => setCurrencyCode(v)}
            name="currencyCode"
            defaultCurrency={defaultCurrency as SupportedCurrencyCode}
          />
          {currencyCode !== defaultCurrency &&
            rateInfo &&
            !rateInfo.staleFallback && (
              <p className="text-on-surface-variant text-xs mt-1">
                {tCommon("rateHint", {
                  from: currencyCode,
                  to: defaultCurrency,
                  rate: rateInfo.rate.toFixed(4),
                  date: rateInfo.effectiveDate,
                })}
              </p>
            )}
          {currencyCode !== defaultCurrency && rateInfo?.staleFallback && (
            <p className="text-warning text-xs mt-1">
              {tCommon("rateHintStale", { date: rateInfo.effectiveDate })}
            </p>
          )}
        </div>
      </div>

      <div>
        <label
          htmlFor="cn-reason"
          className="block text-sm font-label text-on-surface mb-1"
        >
          {t("reason")}
        </label>
        <Select value={reason} onValueChange={(v) => setReason(v)}>
          <SelectTrigger id="cn-reason" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={CREDIT_NOTE_REASON.RETURN}>
              {t("reasonReturn")}
            </SelectItem>
            <SelectItem value={CREDIT_NOTE_REASON.CORRECTION}>
              {t("reasonCorrection")}
            </SelectItem>
            <SelectItem value={CREDIT_NOTE_REASON.DISCOUNT}>
              {t("reasonDiscount")}
            </SelectItem>
            <SelectItem value={CREDIT_NOTE_REASON.OTHER}>
              {t("reasonOther")}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div>
        <label
          htmlFor="cn-reasonNote"
          className="block text-sm font-label text-on-surface mb-1"
        >
          {t("reasonNote")}
        </label>
        <Input
          id="cn-reasonNote"
          value={reasonNote}
          onChange={(e) => setReasonNote(e.target.value)}
          placeholder={t("reasonNotePlaceholder")}
        />
      </div>

      <div className="space-y-2">
        <h3 className="font-label text-sm text-on-surface mb-1">
          {t("lineItems")}
        </h3>
        <LineItemsBuilder
          items={items}
          onChange={setItems}
          defaultTaxRate={startRate}
          usesInclusiveTax={false}
          currencyCode={currencyCode}
          lineErrors={attempts ? lineErrors : null}
        />
      </div>

      <Button type="submit" disabled={isPending}>
        {t("save")}
      </Button>
    </form>
  );
}
