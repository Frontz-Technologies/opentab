"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { format, parseISO } from "date-fns";
import { Lock } from "lucide-react";
import type { ExpenseCategory, ExpenseGroup } from "@opentab/db/schema";
import type { ContactWithVat as Contact } from "@/lib/contacts";
import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/ui/date-picker";
import { CurrencyCombobox } from "@/components/ui/currency-combobox";
import { SupplierCombobox } from "@/components/expenses/supplier-combobox";
import type { SupportedCurrencyCode } from "@/lib/currency";
import { CategoryCombobox } from "../../new/category-combobox";
import type { ExpenseEditValues } from "./expense-edit-form";

type SectionProps = {
  values: ExpenseEditValues;
  set: <K extends keyof ExpenseEditValues>(
    key: K,
    value: ExpenseEditValues[K],
  ) => void;
};

const textareaClass =
  "w-full rounded-lg bg-surface-container-low border border-on-surface/10 px-3 py-2 text-sm text-on-surface";

/**
 * Says why the amount is fixed. The Inbox link is shown only when an open
 * "amount differs" item exists; otherwise the way out is a new expense.
 */
export function LockedBanner({ hasFlag }: { hasFlag: boolean }) {
  const t = useTranslations("expenses");
  return (
    <div
      role="note"
      className="flex gap-3 rounded-lg border border-outline/20 bg-surface-container-low p-4 text-sm text-on-surface"
    >
      <Lock className="h-4 w-4 mt-0.5 shrink-0" aria-hidden />
      <div className="space-y-1">
        <p>{t("lockedBanner")}</p>
        {hasFlag ? (
          <Link
            href="/inbox"
            className="text-primary underline underline-offset-2"
          >
            {t("lockedBannerLink")}
          </Link>
        ) : (
          <p>{t("lockedBannerDelete")}</p>
        )}
      </div>
    </div>
  );
}

export function SupplierSection({
  values,
  set,
  contacts,
}: SectionProps & { contacts: Contact[] }) {
  const t = useTranslations("expenses");
  const tCommon = useTranslations("common");
  const tContacts = useTranslations("contacts");
  const selectedContact = contacts.find((c) => c.id === values.contactId);
  return (
    <div className="bg-surface-container rounded-xl p-6 space-y-4">
      <h2 className="font-headline text-lg font-semibold text-on-surface">
        {t("supplier")}
      </h2>
      {values.contactId && selectedContact ? (
        <div className="flex items-center justify-between gap-3 rounded-lg bg-surface-container-low px-3.5 py-3 border border-outline/15">
          <div className="flex flex-col min-w-0">
            <span className="text-sm font-medium text-on-surface truncate">
              {selectedContact.displayName}
            </span>
            {selectedContact.vatNumber && (
              <span className="text-xs text-on-surface-variant font-mono">
                {selectedContact.vatNumber}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => set("contactId", "")}
            className="shrink-0 text-xs text-on-surface-variant hover:text-on-surface px-2 py-1 rounded hover:bg-surface-container-high"
          >
            {tCommon("clear")}
          </button>
        </div>
      ) : (
        <>
          <SupplierCombobox
            value={values.contactName}
            onChange={(v) => set("contactName", v)}
            onSelect={(c) => {
              set("contactId", c.id);
              set("contactName", c.displayName);
              set("contactVatNumber", c.vatNumber ?? "");
            }}
            contacts={contacts}
            placeholder={t("selectOrTypeSupplier")}
          />
          <Input
            value={values.contactVatNumber}
            onChange={(e) => set("contactVatNumber", e.target.value)}
            placeholder={tContacts("vatNumber")}
            maxLength={50}
            aria-label={tContacts("vatNumber")}
          />
        </>
      )}
    </div>
  );
}

export function DetailsSection({
  values,
  set,
  categories,
  groups,
  defaultCurrency,
  locked,
  dateError,
}: SectionProps & {
  categories: ExpenseCategory[];
  groups: ExpenseGroup[];
  defaultCurrency: string;
  locked: boolean;
  dateError?: string;
}) {
  const t = useTranslations("expenses");
  const locale = useLocale();

  function groupName(g: ExpenseGroup): string {
    if (locale === "el" && g.nameEl) return g.nameEl;
    if (locale === "es" && g.nameEs) return g.nameEs;
    if (locale === "de" && g.nameDe) return g.nameDe;
    return g.nameEn;
  }

  return (
    <div className="bg-surface-container rounded-xl p-6 space-y-4">
      <h2 className="font-headline text-lg font-semibold text-on-surface">
        {t("details")}
      </h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-label text-on-surface/60 mb-1">
            {t("category")} <span className="text-tertiary">*</span>
          </label>
          <CategoryCombobox
            value={values.categoryId || undefined}
            onChange={(v) => set("categoryId", v)}
            categories={categories.map((c) => ({
              id: c.id,
              name: c.name,
              groupCode: c.groupCode,
            }))}
            groupNameForLocale={(code) => {
              const g = groups.find((gr) => gr.code === code);
              return g ? groupName(g) : code;
            }}
          />
        </div>
        <div>
          <label className="block text-sm font-label text-on-surface/60 mb-1">
            {t("supplierInvoiceNumber")}
          </label>
          <Input
            value={values.supplierInvoiceNumber}
            onChange={(e) => set("supplierInvoiceNumber", e.target.value)}
            maxLength={100}
          />
        </div>
        <div>
          <label className="block text-sm font-label text-on-surface/60 mb-1">
            {t("expenseDate")} <span className="text-tertiary">*</span>
          </label>
          <DatePicker
            value={
              values.expenseDate ? parseISO(values.expenseDate) : undefined
            }
            onChange={(d) =>
              set("expenseDate", d ? format(d, "yyyy-MM-dd") : "")
            }
            ariaLabel={t("expenseDate")}
            invalid={!!dateError}
            ariaDescribedBy="expense-date-error"
          />
          {dateError && (
            <p
              id="expense-date-error"
              role="alert"
              className="mt-1 text-xs text-error"
            >
              {dateError}
            </p>
          )}
        </div>
        <div>
          <label className="block text-sm font-label text-on-surface/60 mb-1">
            {t("paymentDate")}
          </label>
          <DatePicker
            value={
              values.paymentDate ? parseISO(values.paymentDate) : undefined
            }
            onChange={(d) =>
              set("paymentDate", d ? format(d, "yyyy-MM-dd") : "")
            }
            ariaLabel={t("paymentDate")}
            clearable
          />
        </div>
        <div>
          <label className="block text-sm font-label text-on-surface/60 mb-1">
            {t("currency")}
          </label>
          <CurrencyCombobox
            value={values.currencyCode as SupportedCurrencyCode}
            onChange={(v) => set("currencyCode", v)}
            defaultCurrency={defaultCurrency as SupportedCurrencyCode}
            disabled={locked}
          />
        </div>
      </div>
    </div>
  );
}

export function NotesSection({ values, set }: SectionProps) {
  const t = useTranslations("expenses");
  return (
    <div className="bg-surface-container rounded-xl p-6 space-y-4">
      <div>
        <label className="block text-sm font-label text-on-surface/60 mb-1">
          {t("description")}
        </label>
        <textarea
          value={values.description}
          onChange={(e) => set("description", e.target.value)}
          rows={3}
          className={textareaClass}
        />
      </div>
      <div>
        <label className="block text-sm font-label text-on-surface/60 mb-1">
          {t("notes")}
        </label>
        <textarea
          value={values.notes}
          onChange={(e) => set("notes", e.target.value)}
          rows={2}
          className={textareaClass}
        />
      </div>
    </div>
  );
}
