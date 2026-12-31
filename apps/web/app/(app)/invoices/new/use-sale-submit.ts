"use client";

import {
  useDocumentSubmit,
  type DocumentOutcome,
  type SavedDocument,
} from "@/components/documents/use-document-submit";
import type { z } from "zod";
import {
  creditFormSchema,
  quoteFormSchema,
  saleFormSchema,
  type CreditFormValues,
  type QuoteFormValues,
  type SaleFormValues,
} from "@/lib/entities";
import {
  saleFormRefusal,
  toCreditInput,
  toQuoteInput,
  toSaleInput,
  type CreditSource,
} from "@/lib/invoicing/client";
import {
  createCreditNote,
  createInvoice,
  createIssuedCreditNote,
  createIssuedInvoice,
  createQuote,
} from "../sale-form-actions";
import { SALE_SCREENS } from "../sale-screen";

export type SaleOutcome = DocumentOutcome;

/** Which form is open, the organisation's own currency and, for a credit note, the invoice the page read. */
export type SaleTarget = { baseCurrency: string } & (
  { kind: "invoice" | "quote" } | { kind: "credit_note"; invoice: CreditSource }
);

type Values = SaleFormValues | CreditFormValues | QuoteFormValues;

/** The form's own check, and the call over the values it passed. */
function stepsOf<T>(
  schema: z.ZodType<T>,
  values: Values,
  call: (form: T) => Promise<SavedDocument>,
) {
  const form = schema.safeParse(values);
  return {
    check: () =>
      form.success ? undefined : saleFormRefusal(form.error.issues),
    send: () => call(form.data as T),
  };
}

function saleSteps(target: SaleTarget, publish: boolean, values: Values) {
  const { baseCurrency } = target;
  if (target.kind === "quote") {
    return stepsOf(quoteFormSchema, values, (form) =>
      createQuote(toQuoteInput(form, baseCurrency)),
    );
  }
  if (target.kind === "credit_note") {
    const create = publish ? createIssuedCreditNote : createCreditNote;
    return stepsOf(creditFormSchema, values, (form) =>
      create(toCreditInput(form, target.invoice, baseCurrency)),
    );
  }
  const create = publish ? createIssuedInvoice : createInvoice;
  return stepsOf(saleFormSchema, values, (form) =>
    create(toSaleInput(form, baseCurrency)),
  );
}

export function useSaleSubmit(target: SaleTarget) {
  const { save, pending, outcome } = useDocumentSubmit(
    SALE_SCREENS[target.kind].path,
  );
  return {
    pending,
    outcome,
    save: (publish: boolean, values: Values) => {
      const { check, send } = saleSteps(target, publish, values);
      save(values, send, check);
    },
  };
}
