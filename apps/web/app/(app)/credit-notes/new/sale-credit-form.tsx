"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useFocusFirstInvalid } from "@/components/invoicing/line-items-builder";
import { RequiredFieldsHint } from "@/components/forms/required-fields-hint";
import { randomUUID } from "@/lib/random-uuid";
import type { CreditFormStart } from "@/lib/invoicing";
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
  start: CreditFormStart;
  /** Org-local calendar day, from the server. */
  today: string;
}

/** The new credit note form: copies the invoice's lines, stays under what is left to credit, and saves through the credit actions. */
export function SaleCreditForm({ invoice, start, today }: SaleCreditFormProps) {
  const t = useTranslations("invoices");
  const tLine = useTranslations("lineItems");
  const te = useTranslations("saleErrors");

  const [issueDate, setIssueDate] = useState(today);
  const [reason, setReason] = useState<CreditReason>("return");
  const [reasonNote, setReasonNote] = useState("");
  const [notes, setNotes] = useState("");
  const [attempts, setAttempts] = useState(0);
  const [publishing, setPublishing] = useState(false);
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

  const { save, pending, outcome } = useSaleSubmit("credit_note");
  const root = useRef<HTMLDivElement>(null);
  useFocusFirstInvalid(root, attempts);

  const lineErrors = figures.errors;
  const overCap =
    Math.round(Number(figures.totals.total) * 100) >
    Math.round(Number(invoice.left) * 100);
  const invalid = items.length === 0 || !issueDate || !!lineErrors || overCap;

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
    setPublishing(publish);
    if (invalid || (publish && reasonMissing)) return;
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
      {outcome && <SaleOutcomeNotice outcome={outcome} kind="credit_note" />}

      {attempts > 0 && (invalid || (publishing && reasonMissing)) && (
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
        attempted={attempts > 0}
      />

      <SaleLinesCard
        items={shownItems}
        onChange={setItems}
        products={[]}
        defaultTaxRate={start.items[0]?.taxRate || "0"}
        inclusive={inclusive}
        currencyCode={invoice.currencyCode}
        totals={figures.totals}
        lineErrors={attempts ? lineErrors : null}
        attempted={attempts > 0}
        exemptions={exemptions}
        onExemption={setExemption}
        publishAttempted={publishing}
      />

      {overCap && (
        <p role="alert" className="text-sm text-error">
          {te("overCredit", { amount: invoice.left })}
        </p>
      )}

      <div className="bg-surface-container rounded-xl p-6 space-y-4">
        <LongText
          id="credit-notes"
          label={t("notes")}
          placeholder={t("notesHelp")}
          value={notes}
          onChange={setNotes}
        />
      </div>

      <RequiredFieldsHint />
      <SaveButtons pending={pending} onSave={submit} />
    </div>
  );
}
