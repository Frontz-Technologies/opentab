"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { format, parseISO } from "date-fns";
import { Lock } from "lucide-react";
import type {
  Contact,
  ExpenseCategory,
  ExpenseGroup,
} from "@opentab/db/schema";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/ui/date-picker";
import { CurrencyCombobox } from "@/components/ui/currency-combobox";
import { UnsavedChangesGuard } from "@/components/forms/unsaved-changes-guard";
import { RequiredFieldsHint } from "@/components/forms/required-fields-hint";
import { SupplierCombobox } from "@/components/expenses/supplier-combobox";
import {
  LineItemsBuilder,
  type LineItem,
} from "@/components/invoicing/line-items-builder";
import type { SupportedCurrencyCode } from "@/lib/currency";
import { CategoryCombobox } from "../../new/category-combobox";
import { updateExpense } from "../../actions";

const SAVE_ERROR_CODES = [
  "notFound",
  "forbidden",
  "referenceNotFound",
  "amountLocked",
  "rateUnavailable",
  "changedElsewhere",
  "invalidItems",
  "saveFailed",
] as const;

type SaveErrorCode = (typeof SAVE_ERROR_CODES)[number];

export interface ExpenseEditValues {
  contactId: string;
  contactName: string;
  contactVatNumber: string;
  categoryId: string;
  expenseDate: string;
  paymentDate: string;
  currencyCode: string;
  usesInclusiveTax: boolean;
  supplierInvoiceNumber: string;
  description: string;
  notes: string;
  items: LineItem[];
}

interface ExpenseEditFormProps {
  expenseId: string;
  version: string;
  /** Gross total as saved. A locked expense must keep it. */
  savedTotal: string;
  locked: boolean;
  initial: ExpenseEditValues;
  contacts: Contact[];
  groups: ExpenseGroup[];
  categories: ExpenseCategory[];
  defaultCurrency: string;
  defaultTaxRate: string;
}

/** The first error code of a failed save, or null when there is none we know. */
function firstCode(error: Record<string, string[] | undefined>) {
  for (const messages of Object.values(error)) {
    const first = messages?.[0];
    if (first) return first;
  }
  return null;
}

const textareaClass =
  "w-full rounded-lg bg-surface-container-low border border-on-surface/10 px-3 py-2 text-sm text-on-surface";

export function ExpenseEditForm(props: ExpenseEditFormProps) {
  const { expenseId, savedTotal, locked, initial } = props;
  const t = useTranslations("expenses");
  const tCommon = useTranslations("common");
  const tContacts = useTranslations("contacts");
  const locale = useLocale();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [version, setVersion] = useState(props.version);
  const [values, setValues] = useState(initial);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof ExpenseEditValues>(
    key: K,
    value: ExpenseEditValues[K],
  ) => setValues((v) => ({ ...v, [key]: value }));

  const selectedContact = props.contacts.find((c) => c.id === values.contactId);
  const isDirty = !saved && JSON.stringify(values) !== JSON.stringify(initial);

  // The builder keeps every line's gross amount up to date.
  const totalCents = values.items.reduce(
    (sum, item) => sum + Math.round(Number(item.lineTotal) * 100),
    0,
  );
  const totalNow = (totalCents / 100).toFixed(2);
  const totalMoved =
    locked && totalCents !== Math.round(Number(savedTotal) * 100);

  function groupName(g: ExpenseGroup): string {
    if (locale === "el" && g.nameEl) return g.nameEl;
    if (locale === "es" && g.nameEs) return g.nameEs;
    if (locale === "de" && g.nameDe) return g.nameDe;
    return g.nameEn;
  }

  function messageFor(code: string | null): string {
    if (code === "categoryRequired") return t("categoryRequired");
    if (code && (SAVE_ERROR_CODES as readonly string[]).includes(code)) {
      return t(`saveError.${code as SaveErrorCode}`);
    }
    return t("saveError.saveFailed");
  }

  function handleSubmit() {
    if (!values.categoryId) return setError(t("categoryRequired"));
    if (values.items.length === 0) return setError(t("itemRequired"));

    const formData = new FormData();
    formData.set("version", version);
    formData.set("contactId", values.contactId);
    formData.set("categoryId", values.categoryId);
    formData.set("expenseDate", values.expenseDate);
    formData.set("paymentDate", values.paymentDate);
    formData.set("currencyCode", values.currencyCode);
    formData.set("usesInclusiveTax", String(values.usesInclusiveTax));
    formData.set("supplierInvoiceNumber", values.supplierInvoiceNumber);
    formData.set(
      "contactName",
      selectedContact?.displayName ?? values.contactName,
    );
    formData.set(
      "contactVatNumber",
      selectedContact?.vatNumber ?? values.contactVatNumber,
    );
    formData.set("description", values.description);
    formData.set("notes", values.notes);
    formData.set("items", JSON.stringify(values.items));

    startTransition(async () => {
      try {
        const result = await updateExpense(expenseId, formData);
        if (result.success) {
          setSaved(true);
          router.push(`/expenses/${expenseId}`);
          router.refresh();
          return;
        }
        // Keep what was typed. After "changed elsewhere" the next save
        // knowingly overwrites the newer version.
        if ("version" in result && result.version) setVersion(result.version);
        setError(messageFor(firstCode(result.error)));
      } catch {
        setError(t("saveError.saveFailed"));
      }
    });
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <UnsavedChangesGuard isDirty={isDirty} />

      {locked && (
        <div
          role="note"
          className="flex gap-3 rounded-lg border border-outline/20 bg-surface-container-low p-4 text-sm text-on-surface"
        >
          <Lock className="h-4 w-4 mt-0.5 shrink-0" aria-hidden />
          <div className="space-y-1">
            <p>{t("lockedBanner")}</p>
            <Link
              href="/documents?tab=todo"
              className="text-primary underline underline-offset-2"
            >
              {t("lockedBannerLink")}
            </Link>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="bg-error/10 text-error rounded-lg p-3 text-sm"
        >
          {error}
        </div>
      )}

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
              onSelect={(c) =>
                setValues((v) => ({
                  ...v,
                  contactId: c.id,
                  contactName: c.displayName,
                  contactVatNumber: c.vatNumber ?? "",
                }))
              }
              contacts={props.contacts}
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
              categories={props.categories.map((c) => ({
                id: c.id,
                name: c.name,
                groupCode: c.groupCode,
              }))}
              groupNameForLocale={(code) => {
                const g = props.groups.find((gr) => gr.code === code);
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
            />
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
            />
          </div>
          <div>
            <label className="block text-sm font-label text-on-surface/60 mb-1">
              {t("currency")}
            </label>
            <CurrencyCombobox
              value={values.currencyCode as SupportedCurrencyCode}
              onChange={(v) => set("currencyCode", v)}
              defaultCurrency={props.defaultCurrency as SupportedCurrencyCode}
              disabled={locked}
            />
          </div>
        </div>
      </div>

      <div className="bg-surface-container rounded-xl p-6">
        <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
          <h2 className="font-headline text-lg font-semibold text-on-surface">
            {t("lineItems")} <span className="text-tertiary">*</span>
          </h2>
          <label
            htmlFor="usesInclusiveTax"
            className="flex items-center gap-2 text-sm text-on-surface-variant"
          >
            <Checkbox
              id="usesInclusiveTax"
              checked={values.usesInclusiveTax}
              onCheckedChange={(v) => set("usesInclusiveTax", v === true)}
            />
            {t("inclusiveTax")}
          </label>
        </div>
        <LineItemsBuilder
          items={values.items}
          onChange={(items) => set("items", items)}
          products={[]}
          defaultTaxRate={props.defaultTaxRate}
          usesInclusiveTax={values.usesInclusiveTax}
          currencyCode={values.currencyCode}
          showDescription={false}
        />
        {totalMoved && (
          <p role="alert" className="mt-3 text-sm text-error">
            {t("totalMustStay", { now: totalNow, saved: savedTotal })}
          </p>
        )}
      </div>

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

      <RequiredFieldsHint />
      <div className="flex items-center justify-end gap-2">
        <Button
          variant="outline"
          type="button"
          onClick={() => router.push(`/expenses/${expenseId}`)}
          disabled={isPending}
        >
          {tCommon("cancel")}
        </Button>
        <Button onClick={handleSubmit} disabled={isPending || totalMoved}>
          {isPending ? t("saving") : t("save")}
        </Button>
      </div>
    </div>
  );
}
