"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { Product } from "@opentab/db/schema";
import { useFocusFirstInvalid } from "@/components/invoicing/line-items-builder";
import { RequiredFieldsHint } from "@/components/forms/required-fields-hint";
import { randomUUID } from "@/lib/random-uuid";
import { SaleClientField, type ClientOption } from "./sale-client-field";
import { SaleLinesCard } from "./sale-lines-card";
import { SaleDetails } from "./sale-details";
import {
  saleDueBefore,
  saleDueDate,
  saleFormValues,
  saleRateMissing,
} from "./sale-form-values";
import { LongText, SaveButtons } from "./sale-form-parts";
import { useSaleLines } from "./use-sale-lines";
import { useSaleSubmit } from "./use-sale-submit";
import { SaleOutcomeNotice } from "./sale-outcome";

interface SaleFormProps {
  contacts: ClientOption[];
  products: Product[];
  baseCurrency: string;
  defaultTaxRate: string;
  /** Org-local calendar day, from the server. */
  today: string;
}

/** The new invoice form: picks a client, fills the sale details, and saves through the sale actions. */
export function SaleForm({
  contacts,
  products,
  baseCurrency,
  defaultTaxRate,
  today,
}: SaleFormProps) {
  const t = useTranslations("invoices");
  const tLine = useTranslations("lineItems");

  const [client, setClient] = useState<ClientOption | null>(null);
  const [issueDate, setIssueDate] = useState(today);
  const [dueDate, setDueDate] = useState<string | undefined>(undefined);
  const [currencyCode, setCurrencyCode] = useState(baseCurrency);
  const [rate, setRate] = useState("");
  const [rateTouched, setRateTouched] = useState(false);
  const [notes, setNotes] = useState("");
  const [terms, setTerms] = useState("");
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
    setInclusive,
    figures,
    reasonMissing,
  } = useSaleLines(currencyCode);

  const { save, pending, outcome } = useSaleSubmit();
  const root = useRef<HTMLDivElement>(null);
  useFocusFirstInvalid(root, attempts);

  const shownDue = saleDueDate(issueDate, dueDate, client?.defaultPaymentTerms);
  const dueBefore = saleDueBefore(shownDue, issueDate);
  const rateMissing = saleRateMissing(rate, currencyCode, baseCurrency);
  const lineErrors = figures.errors;
  const invalid =
    !client ||
    items.length === 0 ||
    !issueDate ||
    dueBefore ||
    rateMissing ||
    !!lineErrors;

  function onRateType(v: string) {
    setRate(v);
    setRateTouched(true);
  }

  function changeCurrency(code: string) {
    setCurrencyCode(code);
    setRate("");
    setRateTouched(false);
  }

  function pickClient(c: ClientOption) {
    setClient(c);
    if (c.defaultCurrency && c.defaultCurrency !== currencyCode)
      changeCurrency(c.defaultCurrency);
  }

  function submit(publish: boolean) {
    setAttempts((n) => n + 1);
    setPublishing(publish);
    if (invalid || !client || (publish && reasonMissing)) return;
    save(
      publish,
      saleFormValues(
        {
          contactId: client.id,
          issueDate,
          dueDate,
          currencyCode,
          exchangeRate: rate,
          pricesIncludeTax: inclusive,
          notes,
          terms,
          items,
          attemptId,
          exemptions,
        },
        baseCurrency,
      ),
    );
  }

  return (
    <div className="space-y-6 max-w-4xl" ref={root}>
      {outcome && <SaleOutcomeNotice outcome={outcome} />}

      {attempts > 0 && (invalid || (publishing && reasonMissing)) && (
        <div
          role="alert"
          className="bg-error/10 text-error rounded-lg p-3 text-sm"
        >
          {tLine("fixHighlighted")}
        </div>
      )}

      <div className="bg-surface-container rounded-xl p-6 space-y-4">
        <h2 className="font-headline text-lg font-semibold text-on-surface">
          {t("client")} <span className="text-tertiary">*</span>
        </h2>
        <SaleClientField
          contacts={contacts}
          value={client?.id ?? ""}
          error={attempts > 0 && !client ? t("selectClient") : undefined}
          onSelect={pickClient}
        />
      </div>

      <SaleDetails
        issueDate={issueDate}
        onIssueDate={setIssueDate}
        dueDate={shownDue}
        onDueDate={setDueDate}
        dueBefore={dueBefore}
        currency={currencyCode}
        base={baseCurrency}
        onCurrency={changeCurrency}
        rate={rate}
        rateTouched={rateTouched}
        rateMissing={rateMissing}
        onRateFill={setRate}
        onRateType={onRateType}
        attempted={attempts > 0}
      />

      <SaleLinesCard
        items={shownItems}
        onChange={setItems}
        products={products}
        defaultTaxRate={defaultTaxRate}
        inclusive={inclusive}
        onInclusive={setInclusive}
        currencyCode={currencyCode}
        totals={figures.totals}
        lineErrors={attempts ? lineErrors : null}
        attempted={attempts > 0}
        exemptions={exemptions}
        onExemption={setExemption}
        publishAttempted={publishing}
      />

      <div className="bg-surface-container rounded-xl p-6 space-y-4">
        <LongText
          id="sale-notes"
          label={t("notes")}
          placeholder={t("notesHelp")}
          value={notes}
          onChange={setNotes}
        />
        <LongText
          id="sale-terms"
          label={t("terms")}
          placeholder={t("termsHelp")}
          value={terms}
          onChange={setTerms}
        />
      </div>

      <RequiredFieldsHint />
      <SaveButtons pending={pending} onSave={submit} />
    </div>
  );
}
