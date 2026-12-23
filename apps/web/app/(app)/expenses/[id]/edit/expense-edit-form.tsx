"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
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
import { lineFieldErrors } from "@/lib/entities/document-line";
import { updateExpense } from "../../actions";
import { savedLineTotal } from "../../stored-line-match";
import { SavedAmounts } from "./saved-amounts";
import { hasFieldErrors, validateExpenseEdit } from "./validate-expense-edit";
import {
  LockedBanner,
  DetailsSection,
  NotesSection,
  SupplierSection,
} from "./expense-edit-sections";

const SAVE_ERROR_CODES = [
  "notFound",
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
  const tLine = useTranslations("lineItems");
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

  // Saved lines may not sum to the saved total, so totals are compared only
  // after an amount changes. Lines match saved lines by id, like the server.
  const {
    totalCents,
    taxCents,
    edited: amountsEdited,
  } = savedLineTotal(
    values.items,
    initial.items,
    values.usesInclusiveTax === initial.usesInclusiveTax,
  );
  const totalNow = (totalCents / 100).toFixed(2);
  const totalMoved =
    locked &&
    !keepAmounts &&
    amountsEdited &&
    totalCents !== Math.round(Number(savedTotal) * 100);

  // Blank fields are named once the user has tried to save.
  const [attempts, setAttempts] = useState(0);
  const attempted = attempts > 0;
  // After a refused save the focus goes to the first wrong field of the form.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (attempts > 0)
      root.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [attempts]);
  const fieldErrors = validateExpenseEdit(values);
  // Lines are not checked while the saved amounts are kept.
  const lineErrors = keepAmounts ? undefined : lineFieldErrors(values.items);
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
    setAttempts((n) => n + 1);
    if (hasFieldErrors(fieldErrors) || lineErrors) {
      return setError(tLine("fixHighlighted"));
    }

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
        if (firstCode(result.error) === "forbidden") {
          toast.error(tCommon("noPermission"));
          return;
        }
        setError(messageFor(firstCode(result.error)));
      } catch {
        setError(t("saveError.saveFailed"));
      }
    });
  }

  return (
    <div className="space-y-6 max-w-4xl" ref={root}>
      <UnsavedChangesGuard isDirty={isDirty} />

      {locked && <LockedBanner hasFlag={props.hasAmountMismatchFlag} />}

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
          readOnly={Number(savedTotal) < 0}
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
            footerTotals={{
              subtotal: (totalCents - taxCents) / 100,
              tax: taxCents / 100,
              total: totalCents / 100,
            }}
            fieldErrors={attempted ? lineErrors : undefined}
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
      {/* The alert at the top is out of view on a long form: say it here too. */}
      {error && (
        <p className="text-sm text-error text-right" data-testid="save-error">
          {error}
        </p>
      )}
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
