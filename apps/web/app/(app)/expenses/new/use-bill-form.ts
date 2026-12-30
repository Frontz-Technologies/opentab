"use client";

import { useCallback, useMemo, useState, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { useFocusFirstInvalid } from "@/components/invoicing/line-items-builder";
import { saleFormFigures } from "@/lib/entities";
import { randomUUID } from "@/lib/random-uuid";
import { saleRateMissing } from "../../invoices/new/sale-form-values";
import type { BillFormProps } from "./bill-form";
import type { CreditTarget } from "./credit-bill-card";
import { recordedErrors, type BillFields } from "./form-values";
import type { Touched } from "./receipt-plan";
import { useBillReceipt } from "./use-bill-receipt";
import { useBillSave } from "./use-bill-save";

/** What stops a save, shown at its field after the first attempt. */
function useProblems(props: BillFormProps, fields: BillFields) {
  const t = useTranslations("expenses");
  const te = useTranslations("saleErrors");
  const { edit, credit, stored, baseCurrency, initial } = props;
  const figures = saleFormFigures(
    fields.items,
    fields.usesInclusiveTax,
    fields.currencyCode,
    "bill",
  );
  const named = (f: BillFields) => !!(f.contactId || f.supplierName.trim());
  // Somebody must be owed. An edit of a bill that has none is not refused for it.
  const supplier =
    !named(fields) &&
    (credit
      ? true
      : !fields.paidOn && (!edit || named(initial)) && !edit?.locked);
  const rate =
    saleRateMissing(fields.exchangeRate, fields.currencyCode, baseCurrency) &&
    !edit?.locked;
  const recorded = stored.recorded
    ? recordedErrors(fields, stored)
    : new Set<string>();
  const lines = stored.recorded ? null : figures.errors;
  return {
    figures,
    supplier: supplier ? t("supplierRequired") : undefined,
    date: fields.expenseDate ? undefined : t("dateRequired"),
    rate: rate ? te("rateRequired") : undefined,
    recorded,
    lines,
    noLines: fields.items.length === 0,
  };
}

/** Everything the expense form holds, and what its controls do. */
export function useBillForm(
  props: BillFormProps,
  root: RefObject<HTMLDivElement | null>,
) {
  const { initial, stored, baseCurrency, edit, credit } = props;
  const tLine = useTranslations("lineItems");
  const [fields, setFields] = useState(initial);
  // One id per open form: saving again, also after a lost answer, never makes
  // a second expense.
  const [attemptId] = useState(() => randomUUID());
  const [billId, setBillId] = useState(credit?.billId);
  // A rate that is there, stored or typed, is not looked up again.
  const [rateTouched, setRateTouched] = useState(!!initial.exchangeRate);
  const [rateTyped, setRateTyped] = useState(false);
  // Date, currency and the tax switch start with a value: only a change by the
  // person marks them as theirs.
  const [touched, setTouched] = useState<Touched>({
    date: false,
    currency: false,
    inclusive: false,
  });
  const [attempts, setAttempts] = useState(0);
  const [error, setError] = useState<string | null>(null);
  useFocusFirstInvalid(root, attempts);

  const patch = useCallback(
    (change: Partial<BillFields>) =>
      setFields((current) => ({ ...current, ...change })),
    [],
  );
  const fillRate = useCallback(
    (exchangeRate: string) => patch({ exchangeRate }),
    [patch],
  );
  /** A new currency has its own rate: the old one goes and is looked up. */
  function applyCurrency(currencyCode: string, change?: Partial<BillFields>) {
    if (currencyCode === fields.currencyCode) return patch(change ?? {});
    setRateTouched(false);
    setRateTyped(false);
    patch({ ...change, currencyCode, exchangeRate: "" });
  }
  const receipt = useBillReceipt({
    fields,
    setFields,
    touched,
    attemptId,
    baseCurrency,
    onError: setError,
  });
  const saving = useBillSave({
    stored,
    baseCurrency,
    attemptId,
    fileId: receipt.file?.fileId,
    edit: edit && {
      id: edit.id,
      kind: edit.kind,
      version: edit.version,
      opened: initial,
    },
    credit: credit && { billId },
  });
  const problems = useProblems(props, fields);
  const dirty = useMemo(
    () => !!receipt.file || JSON.stringify(fields) !== JSON.stringify(initial),
    [fields, initial, receipt.file],
  );

  function submit(separate = false) {
    if (receipt.uploading) return;
    setError(null);
    setAttempts((n) => n + 1);
    const invalid =
      !!(problems.supplier || problems.date || problems.rate) ||
      problems.noLines ||
      !!problems.lines ||
      problems.recorded.size > 0;
    if (invalid) {
      setError(tLine("fixHighlighted"));
      return;
    }
    saving.save(fields, separate);
  }

  return {
    fields,
    patch,
    receipt,
    saving,
    problems,
    shown: attempts > 0,
    error,
    dirty,
    submit,
    billId,
    rateTouched,
    fillRate,
    typeRate(rate: string) {
      setRateTouched(true);
      setRateTyped(true);
      fillRate(rate);
    },
    changeCurrency(currencyCode: string) {
      receipt.release("currencyCode");
      setTouched((s) => ({ ...s, currency: true }));
      applyCurrency(currencyCode);
    },
    /** The picked contact's currency; a stored expense keeps the one it has. */
    followCurrency(currency: string | null | undefined) {
      if (!edit && currency) applyCurrency(currency);
    },
    /** The rate is the one of the date, unless the person typed their own. */
    changeDate(expenseDate: string) {
      setTouched((s) => ({ ...s, date: true }));
      if (rateTyped || expenseDate === fields.expenseDate) {
        return patch({ expenseDate });
      }
      const opened =
        expenseDate === initial.expenseDate &&
        fields.currencyCode === initial.currencyCode &&
        !!initial.exchangeRate;
      setRateTouched(opened);
      patch({ expenseDate, exchangeRate: opened ? initial.exchangeRate : "" });
    },
    changeInclusive(usesInclusiveTax: boolean) {
      setTouched((s) => ({ ...s, inclusive: true }));
      patch({ usesInclusiveTax });
    },
    /** The credit takes its bill's supplier, currency and category. */
    pickBill(bill: CreditTarget) {
      setBillId(bill.id);
      applyCurrency(bill.currencyCode, {
        contactId: bill.contactId ?? "",
        supplierName: bill.supplierName,
        supplierVat: bill.supplierTaxId,
        categoryId: bill.categoryId ?? "",
      });
    },
  };
}

export type BillFormState = ReturnType<typeof useBillForm>;
