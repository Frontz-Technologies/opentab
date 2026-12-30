"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { Product } from "@opentab/db/schema";
import { Button } from "@/components/ui/button";
import {
  useFocusFirstInvalid,
  type LineItem,
} from "@/components/invoicing/line-items-builder";
import { RequiredFieldsHint } from "@/components/forms/required-fields-hint";
import { saleFormFigures } from "@/lib/entities";
import { randomUUID } from "@/lib/random-uuid";
import { SaleClientField, type ClientOption } from "./sale-client-field";
import { SaleLinesCard } from "./sale-lines-card";
import type { ExemptionChoice } from "./sale-exemption-field";
import { SaleDetails } from "./sale-details";
import {
  exemptionMissing,
  saleDueBefore,
  saleDueDate,
  saleFormValues,
  saleRateMissing,
} from "./sale-form-values";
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

/** A labelled text box over the full width. */
function LongText({
  id,
  label,
  placeholder,
  value,
  onChange,
}: {
  id: string;
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <label
        htmlFor={id}
        className="block text-sm font-label text-on-surface/60 mb-1"
      >
        {label}
      </label>
      <textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={3}
        maxLength={50000}
        className="w-full rounded-lg bg-surface-container-low border border-on-surface/10 px-3 py-2 text-sm text-on-surface"
        placeholder={placeholder}
      />
    </div>
  );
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
  const [inclusive, setInclusive] = useState(false);
  const [notes, setNotes] = useState("");
  const [terms, setTerms] = useState("");
  const [items, setItems] = useState<LineItem[]>([]);
  const [exemptions, setExemptions] = useState<Record<string, ExemptionChoice>>(
    {},
  );
  const [attempts, setAttempts] = useState(0);
  const [publishing, setPublishing] = useState(false);
  // one key per open form: saving again, also after a lost answer, never makes a second document
  const [attemptId] = useState(() => randomUUID());

  const { save, pending, outcome } = useSaleSubmit();
  const root = useRef<HTMLDivElement>(null);
  useFocusFirstInvalid(root, attempts);

  const shownDue = saleDueDate(issueDate, dueDate, client?.defaultPaymentTerms);
  const dueBefore = saleDueBefore(shownDue, issueDate);
  const rateMissing = saleRateMissing(rate, currencyCode, baseCurrency);
  const figures = saleFormFigures(items, inclusive, currencyCode);
  const lineErrors = figures.errors;
  const shownItems = items.map((item, i) => ({ ...item, ...figures.lines[i] }));
  const invalid =
    !client ||
    items.length === 0 ||
    !issueDate ||
    dueBefore ||
    rateMissing ||
    !!lineErrors;
  const reasonMissing = items.some((i) => exemptionMissing(i, exemptions));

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
        onExemption={(id, choice) =>
          setExemptions((prev) => ({ ...prev, [id]: choice }))
        }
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
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:gap-3 sm:justify-end">
        <Button
          variant="outline"
          onClick={() => submit(false)}
          disabled={pending}
          className="w-full sm:w-auto"
        >
          {pending ? t("saving") : t("saveAsDraft")}
        </Button>
        <Button
          onClick={() => submit(true)}
          disabled={pending}
          className="w-full sm:w-auto"
        >
          {pending ? t("saving") : t("saveAndPublish")}
        </Button>
      </div>
    </div>
  );
}
