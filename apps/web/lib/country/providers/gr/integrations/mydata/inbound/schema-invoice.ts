import { z } from "zod";
import {
  amountString,
  decimalString,
  intString,
  invoiceTypeString,
  isoDate,
  many,
  markString,
} from "./schema-common";

const text = z.string();

export const classificationSchema = z.object({
  classificationType: text.optional(),
  classificationCategory: text.optional(),
  /** Not read by the sync: any text, so an odd form never skips the record. */
  amount: text.optional(),
  /** Expenses classifications may also carry the VAT split. Not read either. */
  vatAmount: text.optional(),
  vatCategory: intString.optional(),
  vatExemptionCategory: intString.optional(),
  id: intString.optional(),
});

const addressSchema = z.object({
  street: text.optional(),
  number: text.optional(),
  postalCode: text,
  city: text,
});

export const partySchema = z.object({
  vatNumber: text.min(1).max(30),
  country: z.string().regex(/^[A-Z]{2}$/),
  /** Not read by the sync, so any text is kept and never skips the record. */
  branch: text.optional(),
  name: text.optional(),
  address: addressSchema.optional(),
  documentIdNo: text.optional(),
  supplyAccountNo: text.optional(),
  countryDocumentId: text.optional(),
});

const headerSchema = z.object({
  series: text,
  aa: text,
  issueDate: isoDate,
  invoiceType: invoiceTypeString,
  vatPaymentSuspension: text.optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  exchangeRate: decimalString.optional(),
  correlatedInvoices: many(markString),
  selfPricing: text.optional(),
});

export const paymentDetailSchema = z.object({
  type: intString,
  /** Only `type` is read; the amounts are kept as any text. */
  amount: text.optional(),
  paymentMethodInfo: text.optional(),
  tipAmount: text.optional(),
  transactionId: text.optional(),
  tid: text.optional(),
});

const lineSchema = z.object({
  lineNumber: intString,
  recType: intString.optional(),
  itemCode: text.optional(),
  itemDescr: text.optional(),
  quantity: decimalString.optional(),
  measurementUnit: intString.optional(),
  invoiceDetailType: intString.optional(),
  netValue: amountString,
  vatCategory: intString,
  vatAmount: amountString,
  vatExemptionCategory: intString.optional(),
  withheldAmount: amountString.optional(),
  withheldPercentCategory: intString.optional(),
  stampDutyAmount: amountString.optional(),
  feesAmount: amountString.optional(),
  otherTaxesAmount: amountString.optional(),
  deductionsAmount: amountString.optional(),
  lineComments: text.optional(),
  incomeClassification: many(classificationSchema),
  expensesClassification: many(classificationSchema),
});

const taxSchema = z.object({
  taxType: intString,
  taxCategory: intString.optional(),
  underlyingValue: amountString.optional(),
  taxAmount: amountString,
  id: intString.optional(),
});

/** All totals stay available: net, VAT, withheld and gross (gross is after withholding). */
const summarySchema = z.object({
  totalNetValue: amountString,
  totalVatAmount: amountString,
  totalWithheldAmount: amountString,
  totalFeesAmount: amountString,
  totalStampDutyAmount: amountString,
  totalOtherTaxesAmount: amountString,
  totalDeductionsAmount: amountString,
  totalGrossValue: amountString,
  incomeClassification: many(classificationSchema),
  expensesClassification: many(classificationSchema),
});

export const invoiceSchema = z.object({
  uid: text.optional(),
  mark: markString,
  cancelledByMark: markString.optional(),
  authenticationCode: text.optional(),
  transmissionFailure: intString.optional(),
  issuer: partySchema.optional(),
  counterpart: partySchema.optional(),
  invoiceHeader: headerSchema,
  paymentMethods: z
    .object({ paymentMethodDetails: many(paymentDetailSchema) })
    .transform((v) => v.paymentMethodDetails)
    .optional(),
  invoiceDetails: many(lineSchema).refine((rows) => rows.length > 0),
  taxesTotals: z
    .object({ taxes: many(taxSchema) })
    .transform((v) => v.taxes)
    .optional(),
  invoiceSummary: summarySchema,
  qrCodeUrl: text.optional(),
  /** Read by the PDF step; only a string here, never fetched. */
  downloadingInvoiceUrl: text.optional(),
});
