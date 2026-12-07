"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Lock } from "lucide-react";
import type {
  Contact,
  ExpenseCategory,
  ExpenseGroup,
} from "@opentab/db/schema";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { UnsavedChangesGuard } from "@/components/forms/unsaved-changes-guard";
import { RequiredFieldsHint } from "@/components/forms/required-fields-hint";
import {
  LineItemsBuilder,
  type LineItem,
} from "@/components/invoicing/line-items-builder";
import { updateExpense } from "../../actions";
import { SavedAmounts } from "./saved-amounts";
import { hasFieldErrors, validateExpenseEdit } from "./validate-expense-edit";
import {
  DetailsSection,
  NotesSection,
  SupplierSection,
} from "./expense-edit-sections";

const SAVE_ERROR_CODES = [
  "notFound",
  "forbidden",
  "referenceNotFound",
  "amountLocked",
  "itemsRequired",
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
  savedSubtotal: string;
  savedTax: string;
  /** False for an imported expense: it has amounts but no line items. */
  hasItems: boolean;
  locked: boolean;
  /** The locked amount has an open "amount differs" item in To do. */
  hasAmountMismatchFlag: boolean;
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

export function ExpenseEditForm(props: ExpenseEditFormProps) {
  const { expenseId, savedTotal, locked, initial } = props;
  const t = useTranslations("expenses");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [version, setVersion] = useState(props.version);
  const [values, setValues] = useState(initial);
  const [saved, setSaved] = useState(false);
  // Without lines the saved amounts stay, until the user chooses to enter lines.
  const [enteringItems, setEnteringItems] = useState(false);
  const keepAmounts = !props.hasItems && !enteringItems;
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof ExpenseEditValues>(
    key: K,
    value: ExpenseEditValues[K],
  ) => setValues((v) => ({ ...v, [key]: value }));

  const isDirty = !saved && JSON.stringify(values) !== JSON.stringify(initial);

  // The builder keeps every line's gross amount up to date. Saved lines may
  // not add up to the saved total (for example after the amounts were set to a
  // document's total), so the totals are compared only once an amount changed.
  const amountsEdited =
    values.usesInclusiveTax !== initial.usesInclusiveTax ||
    values.items.length !== initial.items.length ||
    values.items.some((item, i) => {
      const was = initial.items[i];
      return (
        item.quantity !== was.quantity ||
        item.unitPrice !== was.unitPrice ||
        item.taxRate !== was.taxRate
      );
    });
  const totalCents = values.items.reduce(
    (sum, item) => sum + Math.round(Number(item.lineTotal) * 100),
    0,
  );
  const totalNow = (totalCents / 100).toFixed(2);
  const totalMoved =
    locked &&
    !keepAmounts &&
    amountsEdited &&
    totalCents !== Math.round(Number(savedTotal) * 100);

  // Blank fields are named once the user has tried to save.
  const [attempted, setAttempted] = useState(false);
  const fieldErrors = validateExpenseEdit(values, !keepAmounts);
  const shown = attempted ? fieldErrors : null;

  function messageFor(code: string | null): string {
    if (code === "categoryRequired") return t("categoryRequired");
    if (code && (SAVE_ERROR_CODES as readonly string[]).includes(code)) {
      return t(`saveError.${code as SaveErrorCode}`);
    }
    return t("saveError.saveFailed");
  }

  function handleSubmit() {
    if (!values.categoryId) return setError(t("categoryRequired"));
    if (!keepAmounts && values.items.length === 0) {
      return setError(t("itemRequired"));
    }
    setAttempted(true);
    if (hasFieldErrors(fieldErrors)) return setError(t("fixHighlighted"));

    const formData = new FormData();
    formData.set("version", version);
    formData.set("contactId", values.contactId);
    formData.set("categoryId", values.categoryId);
    formData.set("expenseDate", values.expenseDate);
    formData.set("paymentDate", values.paymentDate);
    formData.set("currencyCode", values.currencyCode);
    formData.set("usesInclusiveTax", String(values.usesInclusiveTax));
    formData.set("supplierInvoiceNumber", values.supplierInvoiceNumber);
    // The supplier combobox copies the contact's name and VAT number into
    // `values` when it is picked. A contact renamed since is not re-read here.
    formData.set("contactName", values.contactName);
    formData.set("contactVatNumber", values.contactVatNumber);
    formData.set("description", values.description);
    formData.set("notes", values.notes);
    // No lines: the server keeps the saved amounts only if it has none either.
    formData.set("items", JSON.stringify(keepAmounts ? [] : values.items));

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
            {props.hasAmountMismatchFlag ? (
              <Link
                href="/documents?tab=todo"
                className="text-primary underline underline-offset-2"
              >
                {t("lockedBannerLink")}
              </Link>
            ) : (
              <p>{t("lockedBannerDelete")}</p>
            )}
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

      <SupplierSection values={values} set={set} contacts={props.contacts} />

      <DetailsSection
        values={values}
        set={set}
        categories={props.categories}
        groups={props.groups}
        defaultCurrency={props.defaultCurrency}
        locked={locked}
        dateError={shown?.expenseDate ? t("dateRequired") : undefined}
      />

      {keepAmounts ? (
        <SavedAmounts
          subtotal={props.savedSubtotal}
          tax={props.savedTax}
          total={savedTotal}
          currencyCode={values.currencyCode}
          onEnterItems={() => setEnteringItems(true)}
        />
      ) : (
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
            recalcOnMount={false}
            rowErrors={shown?.lines.map((line) => ({
              name: line.name && t(line.name),
              unitPrice: line.unitPrice && t(line.unitPrice),
            }))}
          />
          {totalMoved && (
            <p role="alert" className="mt-3 text-sm text-error">
              {t("totalMustStay", { now: totalNow, saved: savedTotal })}
            </p>
          )}
          {!props.hasItems && (
            <Button
              type="button"
              variant="ghost"
              className="mt-3"
              onClick={() => {
                set("items", []);
                setEnteringItems(false);
              }}
            >
              {t("keepSavedAmounts")}
            </Button>
          )}
        </div>
      )}

      <NotesSection values={values} set={set} />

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
