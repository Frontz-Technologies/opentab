"use client";

import { canBePaidOn } from "@/lib/books/client";
import { format, parseISO } from "date-fns";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import type { ExpenseCategory, ExpenseGroup } from "@opentab/db/schema";
import { formatDay } from "@/app/(app)/documents/format-day";
import { CARD } from "@/app/(app)/documents/sale-detail-parts";
import { SaleRateField } from "@/app/(app)/documents/sale-rate-field";
import { X } from "lucide-react";
import { EmptyEntityHint } from "@/components/forms/empty-entity-hint";
import { Button } from "@/components/ui/button";
import { CurrencyCombobox } from "@/components/ui/currency-combobox";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import type { SupportedCurrencyCode } from "@/lib/currency";
import { GROUP_TYPE_MARKER } from "@/lib/expenses/group-type";
import { CategoryCombobox } from "./category-combobox";
import type { BillFields } from "./form-values";
import { previewClass } from "./supplier-card";
import type { BillReceipt } from "./use-bill-receipt";

/** How the form shows the paid date: a field, a note that there are several payments, or nothing. */
export type PaidOnMode = "field" | "inParts" | "none";

interface Props {
  fields: BillFields;
  patch: (change: Partial<BillFields>) => void;
  receipt: BillReceipt;
  categories: ExpenseCategory[];
  groups: ExpenseGroup[];
  baseCurrency: string;
  paidOnMode: PaidOnMode;
  /** A receipt without proof of payment: "Paid on <date>?", with its words. */
  ask?: { quote: string | null; today: string };
  /** The total of this expense cannot change, nor can its currency. */
  locked: boolean;
  errors: { date?: string; rate?: string };
  rateTouched: boolean;
  onCurrency: (code: string) => void;
  onRateFill: (rate: string) => void;
  onRateType: (rate: string) => void;
  onDate: (date: string) => void;
}

const LABEL = "block text-sm font-label text-on-surface/60 mb-1";

function CategoryField({
  fields,
  patch,
  receipt,
  categories,
  groups,
}: Pick<Props, "fields" | "patch" | "receipt" | "categories" | "groups">) {
  const t = useTranslations("expenses");
  const locale = useLocale();

  const groupName = (code: string) => {
    const g = groups.find((gr) => gr.code === code);
    if (!g) return code;
    const own = { el: g.nameEl, es: g.nameEs, de: g.nameDe }[locale];
    return `${GROUP_TYPE_MARKER[g.type]} ${own || g.nameEn}`;
  };

  // An untouched first line takes the category's name.
  function pick(categoryId: string) {
    receipt.release("categoryId");
    const name = categories.find((c) => c.id === categoryId)?.name;
    const [first, ...rest] = fields.items;
    patch({
      categoryId,
      ...(name &&
        first &&
        !first.name.trim() && { items: [{ ...first, name }, ...rest] }),
    });
  }

  return (
    <div>
      <span className={LABEL}>{t("category")}</span>
      {categories.length === 0 ? (
        <EmptyEntityHint
          message={t("noCategoriesYet")}
          ctaLabel={t("manageCategories")}
          ctaHref="/expenses/categories"
        />
      ) : (
        <div className={previewClass(receipt.previewFields.has("categoryId"))}>
          <CategoryCombobox
            value={fields.categoryId || undefined}
            onChange={pick}
            categories={categories.map((c) => ({
              id: c.id,
              name: c.name,
              groupCode: c.groupCode,
            }))}
            groupNameForLocale={groupName}
          />
          {fields.categoryId && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-1"
              onClick={() => pick("")}
            >
              <X className="mr-1 h-4 w-4" aria-hidden />
              {t("clearCategory")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function Currency(props: Props) {
  const { fields, baseCurrency, locked, errors } = props;
  const t = useTranslations("expenses");
  return (
    <>
      <fieldset disabled={locked} className="min-w-0">
        <span className={LABEL}>{t("currency")}</span>
        <div
          className={previewClass(
            props.receipt.previewFields.has("currencyCode"),
          )}
        >
          <CurrencyCombobox
            value={fields.currencyCode as SupportedCurrencyCode}
            onChange={props.onCurrency}
            name="currencyCode"
            defaultCurrency={baseCurrency as SupportedCurrencyCode}
          />
        </div>
      </fieldset>
      <SaleRateField
        currency={fields.currencyCode}
        base={baseCurrency}
        date={fields.expenseDate}
        value={fields.exchangeRate}
        touched={props.rateTouched}
        error={errors.rate}
        onFill={props.onRateFill}
        onType={props.onRateType}
      />
    </>
  );
}

/** The question a receipt leaves open; the form never fills the date by itself. */
function PaidAsk({ ask, fields, patch }: Props) {
  const t = useTranslations("expenses.proof");
  const format = useFormatter();
  if (!ask || fields.paidOn) return null;
  if (!canBePaidOn(fields.expenseDate, ask.today)) return null;
  return (
    <div
      data-testid="paid-question"
      className="mt-2 space-y-1 [overflow-wrap:anywhere]"
    >
      {ask.quote && (
        <p className="text-xs text-on-surface/60">
          {t("quote", { quote: ask.quote })}
        </p>
      )}
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-auto whitespace-normal"
        onClick={() => patch({ paidOn: fields.expenseDate })}
      >
        {t("ask", { date: formatDay(fields.expenseDate, format) ?? "" })}
      </Button>
    </div>
  );
}

/** Category, supplier's number, dates and currency. */
export function DetailsCard(props: Props) {
  const { fields, patch, receipt, paidOnMode, errors } = props;
  const t = useTranslations("expenses");
  const day = (value: string) => (value ? parseISO(value) : undefined);
  const iso = (d: Date | undefined) => (d ? format(d, "yyyy-MM-dd") : "");

  return (
    <div className={`${CARD} space-y-4`}>
      <h2 className="font-headline text-lg font-semibold text-on-surface">
        {t("details")}
      </h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <CategoryField {...props} />
        <div>
          <label htmlFor="supplier-number" className={LABEL}>
            {t("supplierInvoiceNumber")}
          </label>
          <div
            className={previewClass(
              receipt.previewFields.has("supplierInvoiceNumber"),
            )}
          >
            <Input
              id="supplier-number"
              value={fields.supplierInvoiceNumber}
              onChange={(e) => {
                receipt.release("supplierInvoiceNumber");
                patch({ supplierInvoiceNumber: e.target.value });
              }}
              maxLength={100}
            />
          </div>
        </div>
        <div>
          <span className={LABEL}>
            {t("expenseDate")} <span className="text-tertiary">*</span>
          </span>
          <div
            className={previewClass(receipt.previewFields.has("expenseDate"))}
          >
            <DatePicker
              value={day(fields.expenseDate)}
              onChange={(d) => {
                receipt.release("expenseDate");
                props.onDate(iso(d));
              }}
              ariaLabel={t("expenseDate")}
              clearable
              invalid={!!errors.date}
              ariaDescribedBy="expense-date-error"
            />
          </div>
          {errors.date && (
            <p
              id="expense-date-error"
              role="alert"
              className="mt-1 text-xs text-error"
            >
              {errors.date}
            </p>
          )}
        </div>
        {paidOnMode === "field" && (
          <div>
            <span className={LABEL}>{t("paymentDate")}</span>
            <DatePicker
              value={day(fields.paidOn)}
              onChange={(d) => patch({ paidOn: iso(d) })}
              ariaLabel={t("paymentDate")}
              clearable
            />
            <PaidAsk {...props} />
          </div>
        )}
        {paidOnMode === "inParts" && (
          <p className="text-xs text-on-surface-variant sm:col-span-2">
            {t("paidInParts")}
          </p>
        )}
        <Currency {...props} />
      </div>
    </div>
  );
}
