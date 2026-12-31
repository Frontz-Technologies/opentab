"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { DateField } from "@/components/forms/date-field";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { Input } from "@/components/ui/input";
import { MoneyDisplay } from "@/components/ui/money-display";
import { formatRate } from "@/lib/currency";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type CreditInvoice = {
  id: string;
  number: string | null;
  contactId: string;
  clientName: string;
  currencyCode: string;
  exchangeRate: string;
  pricesIncludeTax: boolean;
  total: string;
  credited: string;
  left: string;
  foreign: boolean;
};

export type CreditReason = "return" | "correction" | "discount" | "other";

interface SaleCreditDetailsProps {
  invoice: CreditInvoice;
  issueDate: string;
  onIssueDate: (v: string) => void;
  reason: CreditReason;
  onReason: (r: CreditReason) => void;
  reasonNote: string;
  onReasonNote: (v: string) => void;
  /** the user pressed a save button at least once */
  attempted: boolean;
}

const REASON_LABELS: Record<CreditReason, string> = {
  return: "reasonReturn",
  correction: "reasonCorrection",
  discount: "reasonDiscount",
  other: "reasonOther",
};

const REASONS = Object.keys(REASON_LABELS) as CreditReason[];

/** The details card of the credit note form: what the invoice is, the issue date, the reason. */
export function SaleCreditDetails({
  invoice,
  issueDate,
  onIssueDate,
  reason,
  onReason,
  reasonNote,
  onReasonNote,
  attempted,
}: SaleCreditDetailsProps) {
  const t = useTranslations("creditNotes");
  const tInv = useTranslations("invoices");
  const numberFormat = useNumberFormat();

  return (
    <div className="bg-surface-container rounded-xl p-6 space-y-4">
      <h2 className="font-headline text-lg font-semibold text-on-surface">
        {tInv("details")}
      </h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <p className="text-sm font-label text-on-surface/60 mb-1">
            {t("creditingInvoice")}
          </p>
          <Link
            href={`/invoices/${invoice.id}`}
            className="text-sm text-primary font-mono"
          >
            {invoice.number ?? invoice.id}
          </Link>
        </div>
        <div>
          <p className="text-sm font-label text-on-surface/60 mb-1">
            {t("client")}
          </p>
          <p className="text-sm text-on-surface">{invoice.clientName}</p>
        </div>
        <div>
          <p className="text-sm font-label text-on-surface/60 mb-1">
            {t("currency")}
          </p>
          <p className="text-sm text-on-surface">{invoice.currencyCode}</p>
        </div>
        {invoice.foreign && (
          <div>
            <p className="text-sm font-label text-on-surface/60 mb-1">
              {t("invoiceRate")}
            </p>
            <p className="text-sm text-on-surface">
              {formatRate(invoice.exchangeRate, numberFormat)}
            </p>
          </div>
        )}
        <div>
          <p className="text-sm font-label text-on-surface/60 mb-1">
            {t("invoiceTotal")}
          </p>
          <MoneyDisplay
            amount={invoice.total}
            currencyCode={invoice.currencyCode}
            className="text-sm text-on-surface"
          />
        </div>
        <div>
          <p className="text-sm font-label text-on-surface/60 mb-1">
            {t("alreadyCredited")}
          </p>
          <MoneyDisplay
            amount={invoice.credited}
            currencyCode={invoice.currencyCode}
            className="text-sm text-on-surface"
          />
        </div>
        <div>
          <p className="text-sm font-label text-on-surface/60 mb-1">
            {t("leftToCredit")}
          </p>
          <MoneyDisplay
            amount={invoice.left}
            currencyCode={invoice.currencyCode}
            className="text-sm text-on-surface"
          />
        </div>
      </div>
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
            error={
              attempted && !issueDate ? tInv("issueDateRequired") : undefined
            }
            errorId="credit-issue-date-error"
          />
        </div>
        <div>
          <label
            htmlFor="credit-reason"
            className="block text-sm font-label text-on-surface/60 mb-1"
          >
            {t("reason")}
          </label>
          <Select
            value={reason}
            onValueChange={(v) => onReason(v as CreditReason)}
          >
            <SelectTrigger id="credit-reason" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {REASONS.map((r) => (
                <SelectItem key={r} value={r}>
                  {t(REASON_LABELS[r])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div>
        <label
          htmlFor="credit-reasonNote"
          className="block text-sm font-label text-on-surface/60 mb-1"
        >
          {t("reasonNote")}
        </label>
        <Input
          id="credit-reasonNote"
          value={reasonNote}
          onChange={(e) => onReasonNote(e.target.value)}
          placeholder={t("reasonNotePlaceholder")}
          maxLength={500}
        />
      </div>
    </div>
  );
}
