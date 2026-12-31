"use client";

import {
  useDocumentSubmit,
  type DocumentOutcome,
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
  type SavedSale,
} from "../sale-form-actions";
import { SALE_SCREENS } from "../sale-screen";

export type SaleOutcome = DocumentOutcome;

/** Which form is open, the organisation's own currency and, for a credit note, the invoice the page read. */
export type SaleTarget = { baseCurrency: string } & (
  { kind: "invoice" | "quote" } | { kind: "credit_note"; invoice: CreditSource }
);

type Values = SaleFormValues | CreditFormValues | QuoteFormValues;

/** Checks the values with the form's own schema, then builds the input and calls the action. */
async function checked<T>(
  schema: z.ZodType<T>,
  values: Values,
  send: (form: T) => Promise<SavedSale>,
) {
  const form = schema.safeParse(values);
  return form.success
    ? send(form.data)
    : { ok: false as const, ...saleFormRefusal(form.error.issues) };
}

function sendSale(target: SaleTarget, publish: boolean, values: Values) {
  const { baseCurrency } = target;
  if (target.kind === "quote") {
    return checked(quoteFormSchema, values, (form) =>
      createQuote(toQuoteInput(form, baseCurrency)),
    );
  }
  if (target.kind === "credit_note") {
    const create = publish ? createIssuedCreditNote : createCreditNote;
    return checked(creditFormSchema, values, (form) =>
      create(toCreditInput(form, target.invoice, baseCurrency)),
    );
  }
  const create = publish ? createIssuedInvoice : createInvoice;
  return checked(saleFormSchema, values, (form) =>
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
    save: (publish: boolean, values: Values) =>
      save(values, () => sendSale(target, publish, values)),
  };
}
