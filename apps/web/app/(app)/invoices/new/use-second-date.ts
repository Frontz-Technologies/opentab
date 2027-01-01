"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { addDaysIso } from "@/lib/iso-date";
import { saleDueBefore, saleDueDate } from "./sale-form-values";

/** The second date of a new sale: an invoice's due date, or a quote's last day of validity. */
export function useSecondDate(
  quote: boolean,
  issueDate: string,
  paymentTerms: number | null | undefined,
) {
  const t = useTranslations("quotes");
  const te = useTranslations("saleErrors");
  // undefined: it follows the issue date; anything else: what the user set
  const [typed, setTyped] = useState<string | undefined>(undefined);

  const shown = quote
    ? (typed ?? addDaysIso(issueDate, 30))
    : saleDueDate(issueDate, typed, paymentTerms);
  const before = saleDueBefore(shown, issueDate);
  const empty = quote && !shown;
  const error = empty
    ? t("validUntilRequired")
    : before
      ? te("validBeforeIssue")
      : undefined;

  return {
    invalid: before || empty,
    fields: {
      dueDate: shown,
      onDueDate: setTyped,
      dueBefore: before,
      ...(quote && {
        secondDateLabel: t("validUntil"),
        secondDateRequired: true,
        secondDateError: error,
      }),
    },
    /** What is saved: a quote always states its date, an invoice only a typed one. */
    values: quote
      ? { dueDate: undefined, validUntil: shown }
      : { dueDate: typed },
  };
}
