"use client";

import {
  useDocumentSubmit,
  type DocumentOutcome,
} from "@/components/documents/use-document-submit";
import {
  createAndPublishCredit,
  createAndPublishSale,
  createCreditDraft,
  createQuote,
  createSaleDraft,
  type SaleFormResult,
} from "../sale-form-actions";
import { SALE_SCREENS, type SaleKind } from "../sale-screen";
import type {
  CreditFormValues,
  QuoteFormValues,
  SaleFormValues,
} from "@/lib/entities";

export type SaleOutcome = DocumentOutcome;

type Action = (
  values: SaleFormValues | CreditFormValues | QuoteFormValues,
) => Promise<SaleFormResult>;

/** The two actions per kind. The pair is built inside save, so a test that mocks only the sale actions never touches the credit exports. */
const ACTION_PAIRS: Record<SaleKind, (publish: boolean) => Action> = {
  invoice: (publish) => (publish ? createAndPublishSale : createSaleDraft),
  credit_note: (publish) =>
    publish ? createAndPublishCredit : createCreditDraft,
  quote: () => createQuote,
};

export function useSaleSubmit(kind: SaleKind = "invoice") {
  const { save, pending, outcome } = useDocumentSubmit<SaleFormResult>(
    SALE_SCREENS[kind].path,
  );
  return {
    pending,
    outcome,
    save: (
      publish: boolean,
      values: SaleFormValues | CreditFormValues | QuoteFormValues,
    ) => save(values, () => ACTION_PAIRS[kind](publish)(values)),
  };
}
