"use client";

import { format, parseISO } from "date-fns";
import { useTranslations } from "next-intl";
import { CurrencyCombobox } from "@/components/ui/currency-combobox";
import type { SupportedCurrencyCode } from "@/lib/currency";
import { DatePicker } from "@/components/ui/date-picker";
import { DateField } from "@/components/forms/date-field";
import { SaleRateField } from "@/app/(app)/documents/sale-rate-field";

interface SaleDetailsProps {
  issueDate: string;
  onIssueDate: (v: string) => void;
  /** the date shown: the user's, or the one the client's terms give */
  dueDate: string;
  onDueDate: (v: string) => void;
  /** the due date is before the issue date */
  dueBefore: boolean;
  currency: string;
  base: string;
  onCurrency: (code: string) => void;
  rate: string;
  rateTouched: boolean;
  rateMissing: boolean;
  onRateFill: (rate: string) => void;
  onRateType: (rate: string) => void;
  /** the user pressed a save button at least once */
  attempted: boolean;
  /** label of the second date when the form means something else than the due date */
  secondDateLabel?: string;
  /** the second date must be filled: the label carries the required mark */
  secondDateRequired?: boolean;
  /** error of the second date; replaces the due date error */
  secondDateError?: string;
}

/** The details card of the sale form: issue and due date, currency and the exchange rate. */
export function SaleDetails({
  issueDate,
  onIssueDate,
  dueDate,
  onDueDate,
  dueBefore,
  currency,
  base,
  onCurrency,
  rate,
  rateTouched,
  rateMissing,
  onRateFill,
  onRateType,
  attempted,
  secondDateLabel,
  secondDateRequired,
  secondDateError,
}: SaleDetailsProps) {
  const t = useTranslations("invoices");
  const te = useTranslations("saleErrors");
  const secondLabel = secondDateLabel ?? t("dueDate");
  const dueError =
    secondDateError ?? (dueBefore ? te("dueBeforeIssue") : undefined);

  return (
    <div className="bg-surface-container rounded-xl p-6 space-y-4">
      <h2 className="font-headline text-lg font-semibold text-on-surface">
        {t("details")}
      </h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-label text-on-surface/60 mb-1">
            {t("issueDate")} <span className="text-tertiary">*</span>
          </label>
          <DateField
            value={issueDate}
            onChange={onIssueDate}
            label={t("issueDate")}
            name="issueDate"
            error={attempted && !issueDate ? t("issueDateRequired") : undefined}
            errorId="issue-date-error"
          />
        </div>
        <div>
          <label className="block text-sm font-label text-on-surface/60 mb-1">
            {secondLabel}
            {secondDateRequired && <span className="text-tertiary"> *</span>}
          </label>
          <DatePicker
            value={dueDate ? parseISO(dueDate) : undefined}
            onChange={(d) => onDueDate(d ? format(d, "yyyy-MM-dd") : "")}
            name="dueDate"
            ariaLabel={secondLabel}
            clearable
            invalid={!!dueError}
            ariaDescribedBy="sale-due-error"
          />
          {dueError && (
            <p
              id="sale-due-error"
              role="alert"
              className="mt-1 text-xs text-error"
            >
              {dueError}
            </p>
          )}
        </div>
        <div>
          <label className="block text-sm font-label text-on-surface/60 mb-1">
            {t("currency")}
          </label>
          <CurrencyCombobox
            value={currency as SupportedCurrencyCode}
            onChange={onCurrency}
            name="currencyCode"
            defaultCurrency={base as SupportedCurrencyCode}
          />
        </div>
        <SaleRateField
          currency={currency}
          base={base}
          date={issueDate}
          value={rate}
          touched={rateTouched}
          error={
            attempted && rateMissing
              ? te(rate ? "rateInvalid" : "rateRequired")
              : undefined
          }
          onFill={onRateFill}
          onType={onRateType}
        />
      </div>
    </div>
  );
}
