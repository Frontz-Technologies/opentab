"use client";

import { useRef, useState } from "react";
import { format, parseISO } from "date-fns";
import { useTranslations } from "next-intl";
import type { Product } from "@opentab/db/schema";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CurrencyCombobox } from "@/components/ui/currency-combobox";
import type { SupportedCurrencyCode } from "@/lib/currency";
import { DatePicker } from "@/components/ui/date-picker";
import {
  LineItemsBuilder,
  useFocusFirstInvalid,
  type LineItem,
} from "@/components/invoicing/line-items-builder";
import { DateField } from "@/components/forms/date-field";
import { RequiredFieldsHint } from "@/components/forms/required-fields-hint";
import {
  lineFormErrors,
  quoteFigures,
  quoteSavedFigures,
} from "@/lib/entities";
import type { ClientOption } from "./sale-contact-dialog";
import { SaleClientField } from "./sale-client-field";
import { SaleRateField } from "./sale-rate-field";
import { saleDueDate, saleFormValues } from "./sale-form-values";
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
  const te = useTranslations("saleErrors");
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
  const [attempts, setAttempts] = useState(0);
  // one key per open form: saving again, also after a lost answer, never makes a second document
  const [attemptId] = useState(() => crypto.randomUUID());

  const { save, pending, outcome } = useSaleSubmit();
  const root = useRef<HTMLDivElement>(null);
  useFocusFirstInvalid(root, attempts);

  const foreign = currencyCode !== baseCurrency;
  const shownDue = saleDueDate(issueDate, dueDate, client?.defaultPaymentTerms);
  const dueError =
    shownDue && issueDate && shownDue < issueDate
      ? te("dueBeforeIssue")
      : undefined;
  const rateOk = /^\d{1,10}(\.\d{1,8})?$/.test(rate) && Number(rate) > 0;
  const rateError = foreign && !rateOk ? te("rateRequired") : undefined;
  const lineErrors = lineFormErrors(
    { items, usesInclusiveTax: inclusive },
    undefined,
    quoteSavedFigures(currencyCode),
  );
  const figures = quoteFigures(items, inclusive, currencyCode);
  const shownItems = items.map((item, i) => ({ ...item, ...figures.lines[i] }));
  const invalid =
    !client ||
    items.length === 0 ||
    !issueDate ||
    !!dueError ||
    !!rateError ||
    !!lineErrors;

  function changeCurrency(code: string) {
    setCurrencyCode(code);
    setRate("");
    setRateTouched(false);
  }

  function pickClient(c: ClientOption) {
    setClient(c);
    if (c.defaultCurrency) changeCurrency(c.defaultCurrency);
  }

  function submit(publish: boolean) {
    setAttempts((n) => n + 1);
    if (invalid || !client) return;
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
        },
        baseCurrency,
      ),
    );
  }

  return (
    <div className="space-y-6 max-w-4xl" ref={root}>
      {outcome && <SaleOutcomeNotice outcome={outcome} />}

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
              onChange={setIssueDate}
              label={t("issueDate")}
              name="issueDate"
              error={
                attempts > 0 && !issueDate ? t("issueDateRequired") : undefined
              }
              errorId="issue-date-error"
            />
          </div>
          <div>
            <label className="block text-sm font-label text-on-surface/60 mb-1">
              {t("dueDate")}
            </label>
            <DatePicker
              value={shownDue ? parseISO(shownDue) : undefined}
              onChange={(d) => setDueDate(d ? format(d, "yyyy-MM-dd") : "")}
              name="dueDate"
              ariaLabel={t("dueDate")}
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
              value={currencyCode as SupportedCurrencyCode}
              onChange={changeCurrency}
              name="currencyCode"
              defaultCurrency={baseCurrency as SupportedCurrencyCode}
            />
          </div>
          <SaleRateField
            currency={currencyCode}
            base={baseCurrency}
            date={issueDate}
            value={rate}
            touched={rateTouched}
            error={attempts > 0 ? rateError : undefined}
            onFill={setRate}
            onType={(v) => {
              setRate(v);
              setRateTouched(true);
            }}
          />
        </div>
      </div>

      <div className="bg-surface-container rounded-xl p-6">
        <div className="flex items-center justify-between gap-2 mb-4 flex-wrap">
          <div className="flex items-center gap-2">
            <h2 className="font-headline text-lg font-semibold text-on-surface">
              {t("lineItems")} <span className="text-tertiary">*</span>
            </h2>
            {items.length === 0 && (
              <p className="text-sm text-on-surface/50">{t("itemRequired")}</p>
            )}
          </div>
          <label
            htmlFor="usesInclusiveTax"
            className="flex items-center gap-2 text-sm text-on-surface-variant"
          >
            <Checkbox
              id="usesInclusiveTax"
              checked={inclusive}
              onCheckedChange={(v) => setInclusive(v === true)}
            />
            {t("inclusiveTax")}
          </label>
        </div>
        <LineItemsBuilder
          items={shownItems}
          onChange={setItems}
          products={products}
          defaultTaxRate={defaultTaxRate}
          usesInclusiveTax={inclusive}
          currencyCode={currencyCode}
          footerTotals={{
            subtotal: Number(figures.totals.subtotal),
            tax: Number(figures.totals.taxAmount),
            total: Number(figures.totals.total),
          }}
          lineErrors={attempts ? lineErrors : null}
        />
      </div>

      <div className="bg-surface-container rounded-xl p-6 space-y-4">
        <div>
          <label className="block text-sm font-label text-on-surface/60 mb-1">
            {t("notes")}
          </label>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            maxLength={50000}
            className="w-full rounded-lg bg-surface-container-low border border-on-surface/10 px-3 py-2 text-sm text-on-surface"
            placeholder={t("notesHelp")}
          />
        </div>
        <div>
          <label className="block text-sm font-label text-on-surface/60 mb-1">
            {t("terms")}
          </label>
          <textarea
            value={terms}
            onChange={(e) => setTerms(e.target.value)}
            rows={3}
            maxLength={50000}
            className="w-full rounded-lg bg-surface-container-low border border-on-surface/10 px-3 py-2 text-sm text-on-surface"
            placeholder={t("termsHelp")}
          />
        </div>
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
