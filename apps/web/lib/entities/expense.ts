import { z } from "zod";
import { lineSchema } from "./document-line";
import { checkAmounts } from "./document-amounts";
import { expenses, expenseItems } from "@opentab/db/schema";

export { expenses, expenseItems };

export const expenseLineItemSchema = lineSchema.extend({
  // The stored line this one stands for, sent by the edit form. Client input:
  // the update only honours ids of the expense's own lines.
  id: z.string().max(64).optional(),
});

/** The fields of an expense, without the amount check: extend this, then add `checkAmounts`. */
export const expenseFieldsSchema = z.object({
  contactId: z.string().uuid().optional().or(z.literal("")),
  categoryId: z.string().min(1, "categoryRequired"),
  expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  paymentDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("")),
  currencyCode: z.string().length(3).default("EUR"),
  usesInclusiveTax: z.coerce.boolean().default(false),
  supplierInvoiceNumber: z.string().max(100).optional().default(""),
  contactName: z.string().max(255).optional().default(""),
  contactVatNumber: z.string().max(50).optional().default(""),
  description: z.string().optional().default(""),
  notes: z.string().optional().default(""),
  items: z
    .array(expenseLineItemSchema)
    .min(1, "At least one line item is required"),
});

export const createExpenseSchema =
  expenseFieldsSchema.superRefine(checkAmounts);

// The new expense form adds one id per form attempt: a repeated submit of the
// same attempt is one expense. `separate` is the user's "save it apart" answer.
export const createExpenseFormSchema = expenseFieldsSchema
  .extend({
    attemptId: z.string().uuid(),
    separate: z.boolean().default(false),
  })
  .superRefine(checkAmounts);

// The attachment sent back by the form after a receipt upload. Client input:
// the storage key is checked separately against the caller's org.
export const expenseAttachmentInputSchema = z.object({
  filePath: z.string().max(512),
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(100),
  fileSize: z.number().int().min(0).max(2147483647),
  fileHash: z.string().min(1).max(64),
});

// A save without lines is valid when the stored expense has none either
// (an imported one). The action checks that against the stored row.
export const updateExpenseSchema = expenseFieldsSchema
  .extend({ items: z.array(expenseLineItemSchema) })
  .superRefine(checkAmounts);

export type ExpenseAttachmentInput = z.infer<
  typeof expenseAttachmentInputSchema
>;
export type ExpenseLineItemInput = z.infer<typeof expenseLineItemSchema>;
export type ExpenseCreateInput = z.infer<typeof createExpenseSchema>;
export type ExpenseUpdateInput = z.infer<typeof updateExpenseSchema>;
