"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { Product } from "@opentab/db/schema";
import { Button } from "@/components/ui/button";
import { useFocusFirstInvalid } from "@/components/invoicing/line-items-builder";
import { RequiredFieldsHint } from "@/components/forms/required-fields-hint";
import { addDaysIso } from "@/lib/iso-date";
import { randomUUID } from "@/lib/random-uuid";
import {
  SaleClientField,
  type ClientOption,
} from "@/app/(app)/invoices/new/sale-client-field";
import { SaleDetails } from "@/app/(app)/invoices/new/sale-details";
import { SaleLinesCard } from "@/app/(app)/invoices/new/sale-lines-card";
import {
  saleDueBefore,
  saleFormValues,
  saleRateMissing,
} from "@/app/(app)/invoices/new/sale-form-values";
import { LongText } from "@/app/(app)/invoices/new/sale-form-parts";
import { useSaleLines } from "@/app/(app)/invoices/new/use-sale-lines";
import { useSaleSubmit } from "@/app/(app)/invoices/new/use-sale-submit";
import { SaleOutcomeNotice } from "@/app/(app)/invoices/new/sale-outcome";

interface QuoteFormProps {
  contacts: ClientOption[];
  products: Product[];
  baseCurrency: string;
  defaultTaxRate: string;
  /** Org-local calendar day, from the server. */
  today: string;
}

/** The new quote form: like the sale form, but the second date is the last day of validity, not a due date. */
export function QuoteForm({
  contacts,
  products,
  baseCurrency,
  defaultTaxRate,
  today,
}: QuoteFormProps) {
  const t = useTranslations("quotes");
  const tInv = useTranslations("invoices");
  const tLine = useTranslations("lineItems");
  const te = useTranslations("saleErrors");

  const [client, setClient] = useState<ClientOption | null>(null);
  const [issueDate, setIssueDate] = useState(today);
  // undefined: it follows the issue date (+30); anything else: what the user set
  const [validUntil, setValidUntil] = useState<string | undefined>(undefined);
  const [currencyCode, setCurrencyCode] = useState(baseCurrency);
  const [rate, setRate] = useState("");
  const [rateTouched, setRateTouched] = useState(false);
  const [notes, setNotes] = useState("");
  const [terms, setTerms] = useState("");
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
    setInclusive,
    figures,
    reasonMissing,
  } = useSaleLines(currencyCode);

  const { save, pending, outcome } = useSaleSubmit({
    kind: "quote",
    baseCurrency,
  });
  const root = useRef<HTMLDivElement>(null);
  useFocusFirstInvalid(root, attempts);

  const shownValid = validUntil ?? addDaysIso(issueDate, 30);
  const validEmpty = !shownValid;
  const validBefore = saleDueBefore(shownValid, issueDate);
  const rateMissing = saleRateMissing(rate, currencyCode, baseCurrency);
  const lineErrors = figures.errors;
  const invalid =
    !client ||
    items.length === 0 ||
    !issueDate ||
    validEmpty ||
    validBefore ||
    rateMissing ||
    !!lineErrors ||
    reasonMissing;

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

  function submit() {
    setAttempts((n) => n + 1);
    if (invalid || !client) return;
    save(false, {
      ...saleFormValues(
        {
          contactId: client.id,
          issueDate,
          dueDate: undefined,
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
      validUntil: shownValid,
    });
  }

  return (
    <div className="space-y-6 max-w-4xl" ref={root}>
      {outcome && <SaleOutcomeNotice outcome={outcome} kind="quote" />}

      {attempts > 0 && invalid && (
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
        dueDate={shownValid}
        onDueDate={setValidUntil}
        dueBefore={validBefore}
        currency={currencyCode}
        base={baseCurrency}
        onCurrency={changeCurrency}
        rate={rate}
        rateTouched={rateTouched}
        rateMissing={rateMissing}
        onRateFill={setRate}
        onRateType={onRateType}
        attempted={attempts > 0}
        secondDateLabel={t("validUntil")}
        secondDateRequired
        secondDateError={
          validEmpty
            ? t("validUntilRequired")
            : validBefore
              ? te("validBeforeIssue")
              : undefined
        }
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
      />

      <div className="bg-surface-container rounded-xl p-6 space-y-4">
        <LongText
          id="sale-notes"
          label={tInv("notes")}
          placeholder={tInv("notesHelp")}
          value={notes}
          onChange={setNotes}
        />
        <LongText
          id="sale-terms"
          label={tInv("terms")}
          placeholder={tInv("termsHelp")}
          value={terms}
          onChange={setTerms}
        />
      </div>

      <RequiredFieldsHint />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:gap-3 sm:justify-end">
        <Button
          onClick={submit}
          disabled={pending}
          className="w-full sm:w-auto"
        >
          {pending ? t("saving") : t("saveAsDraft")}
        </Button>
      </div>
    </div>
  );
}
