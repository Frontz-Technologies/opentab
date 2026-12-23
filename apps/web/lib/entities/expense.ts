import { z } from "zod";
import { numberInput } from "./number-input";
import { expenses, expenseItems } from "@opentab/db/schema";

export { expenses, expenseItems };

export const expenseLineItemSchema = z.object({
  // The stored line this one stands for, sent by the edit form. Client input:
  // the update only honours ids of the expense's own lines.
  id: z.string().max(64).optional(),
  sortOrder: numberInput({ int: true, min: 0 }),
  name: z.string().min(1).max(255),
  description: z.string().optional().default(""),
  quantity: z.string().regex(/^\d+(\.\d{1,4})?$/),
  unitPrice: z.string().regex(/^\d+(\.\d{1,2})?$/),
  taxRate: z.string().regex(/^\d+(\.\d{1,2})?$/),
});

export const createExpenseSchema = z.object({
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

// The new expense form adds one id per form attempt: a repeated submit of the
// same attempt is one expense. `separate` is the user's "save it apart" answer.
export const createExpenseFormSchema = createExpenseSchema.extend({
  attemptId: z.string().uuid(),
  separate: z.boolean().default(false),
});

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
export const updateExpenseSchema = createExpenseSchema.extend({
  items: z.array(expenseLineItemSchema),
});

export type ExpenseAttachmentInput = z.infer<
  typeof expenseAttachmentInputSchema
>;
export type ExpenseLineItemInput = z.infer<typeof expenseLineItemSchema>;
export type ExpenseCreateInput = z.infer<typeof createExpenseSchema>;
export type ExpenseUpdateInput = z.infer<typeof updateExpenseSchema>;
