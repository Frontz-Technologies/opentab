"use client";

import { useCallback, useState } from "react";
import type { BillFields } from "./form-values";

/** The exchange rate of the form: whose it is, and when it is looked up again. */
export function useBillRate(
  initial: BillFields,
  fields: BillFields,
  patch: (change: Partial<BillFields>) => void,
) {
  // A rate that is there, stored or typed, is not looked up again.
  const [touched, setTouched] = useState(!!initial.exchangeRate);
  const [typed, setTyped] = useState(false);
  const fill = useCallback(
    (exchangeRate: string) => patch({ exchangeRate }),
    [patch],
  );
  return {
    touched,
    fill,
    type(rate: string) {
      setTouched(true);
      setTyped(true);
      fill(rate);
    },
    /** A new currency has its own rate: the old one goes and is looked up. */
    applyCurrency(currencyCode: string, change?: Partial<BillFields>) {
      if (currencyCode === fields.currencyCode) return patch(change ?? {});
      setTouched(false);
      setTyped(false);
      patch({ ...change, currencyCode, exchangeRate: "" });
    },
    /** The rate is the one of the date, unless the person typed their own. */
    changeDate(expenseDate: string) {
      if (typed || expenseDate === fields.expenseDate) {
        return patch({ expenseDate });
      }
      const opened =
        expenseDate === initial.expenseDate &&
        fields.currencyCode === initial.currencyCode &&
        !!initial.exchangeRate;
      setTouched(opened);
      patch({ expenseDate, exchangeRate: opened ? initial.exchangeRate : "" });
    },
  };
}
