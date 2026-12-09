import type { z } from "zod";
import type { Continuation } from "./request-query";
import type {
  cancelledInvoiceSchema,
  expensesClassificationDocSchema,
  incomeClassificationDocSchema,
  paymentMethodDocSchema,
} from "./schema-events";
import type { AmountReason } from "./xsd-numbers";
import type { invoiceSchema, partySchema } from "./schema-invoice";

export type { Continuation };

/**
 * One invoice as AADE reports it. Amounts are the XML text when it was
 * already plain, otherwise its plain form (`12.500` -> `12.50`, never
 * rounded). Quantities, exchange rates and MARKs are the exact text. `invoiceSummary` keeps net, VAT,
 * withheld and gross together; `totalGrossValue` is after withholding.
 */
export type ParsedInvoice = z.output<typeof invoiceSchema>;
export type ParsedParty = z.output<typeof partySchema>;
export type ParsedCancellation = z.output<typeof cancelledInvoiceSchema>;
export type ParsedIncomeClassificationDoc = z.output<
  typeof incomeClassificationDocSchema
>;
export type ParsedExpensesClassificationDoc = z.output<
  typeof expensesClassificationDocSchema
>;
export type ParsedPaymentMethodDoc = z.output<typeof paymentMethodDocSchema>;

export type RequestedDocList =
  | "invoices"
  | "cancelledInvoices"
  | "incomeClassifications"
  | "expensesClassifications"
  | "paymentMethods";

/** A record that failed validation. Paths are schema paths, never values. */
export interface RejectedRecord {
  list: RequestedDocList;
  index: number;
  /** The record's MARK, only when it is itself a valid MARK. */
  mark: string | null;
  paths: string[];
  /** Why each path failed, in the same order; null when the failure is not an amount check (for example a bad MARK). */
  reasons: (AmountReason | null)[];
  /** Issue date of a rejected invoice, set only when that field is a valid date, so the sync can count it as before the start date. */
  issueDate?: string;
}

export interface RequestedDocPage {
  continuation: Continuation | null;
  invoices: ParsedInvoice[];
  cancelledInvoices: ParsedCancellation[];
  incomeClassifications: ParsedIncomeClassificationDoc[];
  expensesClassifications: ParsedExpensesClassificationDoc[];
  paymentMethods: ParsedPaymentMethodDoc[];
  rejected: RejectedRecord[];
}
