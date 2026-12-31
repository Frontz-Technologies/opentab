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
import { useBillRate } from "./use-bill-rate";
import { useBillReceipt } from "./use-bill-receipt";
import { useBillSave } from "./use-bill-save";

/** What stops a save, shown at its field after the first attempt. */
function useProblems(props: BillFormProps, fields: BillFields) {
  const t = useTranslations("expenses");
  const te = useTranslations("saleErrors");
  const { edit, credit, stored, baseCurrency, initial, inbox } = props;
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
      : // A file from the inbox always needs one, also when paid.
        (!!inbox || !fields.paidOn) &&
        (!edit || named(initial)) &&
        !edit?.locked);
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
    rate: rate
      ? te(fields.exchangeRate ? "rateInvalid" : "rateRequired")
      : undefined,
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
  const { initial, stored, baseCurrency, edit, credit, inbox } = props;
  const tLine = useTranslations("lineItems");
  const [fields, setFields] = useState(initial);
  // One id per open form: saving again, also after a lost answer, never makes
  // a second expense.
  const [attemptId] = useState(() => randomUUID());
  const [billId, setBillId] = useState(credit?.billId);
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
  const rate = useBillRate(initial, fields, patch);
  const receipt = useBillReceipt({
    fields,
    setFields,
    touched,
    attemptId,
    baseCurrency,
    onError: setError,
    forCredit: !!credit,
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
    inboxId: inbox?.id,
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
    rateTouched: rate.touched,
    fillRate: rate.fill,
    typeRate: rate.type,
    changeCurrency(currencyCode: string) {
      receipt.release("currencyCode");
      setTouched((s) => ({ ...s, currency: true }));
      rate.applyCurrency(currencyCode);
    },
    /** The picked contact's currency; a stored expense keeps the one it has. */
    followCurrency(currency: string | null | undefined) {
      if (!edit && currency) rate.applyCurrency(currency);
    },
    changeDate(expenseDate: string) {
      setTouched((s) => ({ ...s, date: true }));
      rate.changeDate(expenseDate);
    },
    changeInclusive(usesInclusiveTax: boolean) {
      setTouched((s) => ({ ...s, inclusive: true }));
      patch({ usesInclusiveTax });
    },
    /** The credit takes its bill's supplier, currency and category. */
    pickBill(bill: CreditTarget) {
      setBillId(bill.id);
      rate.applyCurrency(bill.currencyCode, {
        contactId: bill.contactId ?? "",
        supplierName: bill.supplierName,
        supplierVat: bill.supplierTaxId,
        categoryId: bill.categoryId ?? "",
      });
    },
  };
}

export type BillFormState = ReturnType<typeof useBillForm>;
