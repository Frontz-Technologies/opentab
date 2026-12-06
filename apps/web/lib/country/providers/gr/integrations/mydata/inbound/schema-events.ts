import { z } from "zod";
import { intString, isoDate, many, markString } from "./schema-common";
import { classificationSchema, paymentDetailSchema } from "./schema-invoice";

const text = z.string();

// Same limits as the request builder, so a token we accept can be sent back.
const tokenKey = z
  .string()
  .min(1)
  .max(1024)
  // eslint-disable-next-line no-control-regex
  .regex(/^[^\u0000-\u001f\u007f]*$/);

export const continuationSchema = z.object({
  nextPartitionKey: tokenKey,
  nextRowKey: tokenKey,
});

export const cancelledInvoiceSchema = z.object({
  invoiceMark: markString,
  cancellationMark: markString,
  cancellationDate: isoDate,
});

export const incomeClassificationDocSchema = z.object({
  invoiceMark: markString,
  classificationMark: markString.optional(),
  entityVatNumber: text.optional(),
  transactionMode: intString.optional(),
  invoicesIncomeClassificationDetails: many(
    z.object({
      lineNumber: intString,
      incomeClassificationDetailData: many(classificationSchema),
    }),
  ),
});

export const expensesClassificationDocSchema = z.object({
  invoiceMark: markString,
  classificationMark: markString.optional(),
  entityVatNumber: text.optional(),
  transactionMode: intString.optional(),
  invoicesExpensesClassificationDetails: many(
    z.object({
      lineNumber: intString,
      expensesClassificationDetailData: many(classificationSchema),
    }),
  ),
  classificationPostMode: intString.optional(),
});

export const paymentMethodDocSchema = z.object({
  invoiceMark: markString,
  paymentMethodMark: markString.optional(),
  entityVatNumber: text.optional(),
  paymentMethodDetails: many(paymentDetailSchema),
});
