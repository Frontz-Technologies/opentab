"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useFocusFirstInvalid } from "@/components/invoicing/line-items-builder";
import { RequiredFieldsHint } from "@/components/forms/required-fields-hint";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { formatMoney } from "@/lib/currency";
import { randomUUID } from "@/lib/random-uuid";
import type { CreditFormStart } from "@/lib/invoicing/client";
import { SaleLinesCard } from "../../invoices/new/sale-lines-card";
import { LongText, SaveButtons } from "../../invoices/new/sale-form-parts";
import { saleFormLines } from "../../invoices/new/sale-form-values";
import { useSaleLines } from "../../invoices/new/use-sale-lines";
import { useSaleSubmit } from "../../invoices/new/use-sale-submit";
import { SaleOutcomeNotice } from "../../invoices/new/sale-outcome";
import {
  SaleCreditDetails,
  type CreditInvoice,
  type CreditReason,
} from "./sale-credit-details";

interface SaleCreditFormProps {
  invoice: CreditInvoice;
  /** The organisation's own currency. */
  baseCurrency: string;
  start: CreditFormStart;
  /** Org-local calendar day, from the server. */
  today: string;
}

/** The new credit note form: copies the invoice's lines, stays under what is left to credit, and saves through the credit actions. */
export function SaleCreditForm({
  invoice,
  baseCurrency,
  start,
  today,
}: SaleCreditFormProps) {
  const t = useTranslations("invoices");
  const tLine = useTranslations("lineItems");
  const te = useTranslations("saleErrors");
  const tCredit = useTranslations("creditNotes");
  const numberFormat = useNumberFormat();

  const [issueDate, setIssueDate] = useState(today);
  const [reason, setReason] = useState<CreditReason>("return");
  const [reasonNote, setReasonNote] = useState("");
  const [notes, setNotes] = useState("");
  const [attempts, setAttempts] = useState(0);
  // one key per open form: saving again, also after a lost answer, never makes a second document
  const [attemptId] = useState(() => randomUUID());

  const {
    items,
    setItems,
    shownItems,
    exemptions,
    setExemption,
    inclusive,
    figures,
    reasonMissing,
  } = useSaleLines(invoice.currencyCode, {
    items: start.items,
    exemptions: start.exemptions,
    inclusive: invoice.pricesIncludeTax,
  });

  const { save, pending, outcome } = useSaleSubmit({
    kind: "credit_note",
    baseCurrency,
    invoice: {
      invoiceId: invoice.id,
      contactId: invoice.contactId,
      currencyCode: invoice.currencyCode,
      exchangeRate: invoice.exchangeRate,
      pricesIncludeTax: invoice.pricesIncludeTax,
    },
  });
  const root = useRef<HTMLDivElement>(null);
  useFocusFirstInvalid(root, attempts);

  const lineErrors = figures.errors;
  const overCap =
    Math.round(Number(figures.totals.total) * 100) >
    Math.round(Number(invoice.left) * 100);
  const invalid =
    items.length === 0 ||
    !issueDate ||
    !!lineErrors ||
    overCap ||
    reasonMissing;
  // After a save that went through, the page reloads with a smaller left; the
  // user's mistake is no longer shown.
  const succeeded = outcome !== null && outcome !== "lost" && "kept" in outcome;

  // a line keeps the invoice's unit code while its unit still reads as the stored word
  function sentLines() {
    return saleFormLines(items, exemptions).map((line, i) => {
      const unit = start.units[items[i].id];
      return unit && items[i].unit === unit.word
        ? { ...line, unitCode: unit.code }
        : line;
    });
  }

  function submit(publish: boolean) {
    setAttempts((n) => n + 1);
    if (invalid) return;
    save(publish, {
      invoiceId: invoice.id,
      issueDate,
      reason,
      reasonNote,
      notes,
      attemptId,
      lines: sentLines(),
    });
  }

  return (
    <div className="space-y-6 max-w-4xl" ref={root}>
      {outcome && (
        <SaleOutcomeNotice
          outcome={outcome}
          kind="credit_note"
          currencyCode={invoice.currencyCode}
        />
      )}

      {attempts > 0 && !succeeded && invalid && (
        <div
          role="alert"
          className="bg-error/10 text-error rounded-lg p-3 text-sm"
        >
          {tLine("fixHighlighted")}
        </div>
      )}

      <SaleCreditDetails
        invoice={invoice}
        issueDate={issueDate}
        onIssueDate={setIssueDate}
        reason={reason}
        onReason={setReason}
        reasonNote={reasonNote}
        onReasonNote={setReasonNote}
        attempted={attempts > 0 && !succeeded}
      />

      <SaleLinesCard
        items={shownItems}
        onChange={setItems}
        products={[]}
        defaultTaxRate={start.items[0]?.taxRate || ""}
        inclusive={inclusive}
        currencyCode={invoice.currencyCode}
        totals={figures.totals}
        lineErrors={attempts && !succeeded ? lineErrors : null}
        attempted={attempts > 0 && !succeeded}
        exemptions={exemptions}
        onExemption={setExemption}
      />

      {overCap && !succeeded && (
        <p
          role="alert"
          tabIndex={-1}
          data-invalid
          className="text-sm text-error outline-none"
        >
          {te("overCredit", {
            amount: formatMoney(Number(invoice.left), invoice.currencyCode, {
              numberFormat,
            }),
          })}
        </p>
      )}

      <div className="bg-surface-container rounded-xl p-6 space-y-4">
        <LongText
          id="credit-notes"
          label={t("notes")}
          placeholder={tCredit("notesHelp")}
          value={notes}
          onChange={setNotes}
        />
      </div>

      <RequiredFieldsHint />
      <SaveButtons pending={pending} onSave={submit} />
    </div>
  );
}
