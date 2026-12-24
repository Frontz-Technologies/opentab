import { revalidatePath } from "next/cache";
import { defineTool } from "./define-tool";
import { z } from "zod";
import type { Db } from "@opentab/db";
import { createDraftExpense } from "@/lib/expenses/draft-expenses";

const createDraftExpenseParameters = z.object({
  contactId: z.string().uuid().optional(),
  categoryId: z.string().uuid().optional(),
  expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  paymentDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  currencyCode: z.string().length(3).optional(),
  usesInclusiveTax: z.boolean().optional(),
  supplierInvoiceNumber: z.string().optional(),
  contactName: z.string().max(255).optional(),
  contactVatNumber: z.string().max(50).optional(),
  description: z.string().optional(),
  notes: z.string().optional(),
  items: z.array(
    z.object({
      name: z.string().min(1).max(255),
      description: z.string().optional(),
      quantity: z.number().positive(),
      unitPrice: z.number().nonnegative(),
      taxRate: z.number().nonnegative(),
    }),
  ),
});

function normalizeArgs(args: z.infer<typeof createDraftExpenseParameters>) {
  return {
    contactId: args.contactId ?? "",
    categoryId: args.categoryId ?? "",
    expenseDate: args.expenseDate,
    paymentDate: args.paymentDate ?? "",
    currencyCode: args.currencyCode ?? "EUR",
    usesInclusiveTax: args.usesInclusiveTax ?? false,
    supplierInvoiceNumber: args.supplierInvoiceNumber ?? "",
    contactName: args.contactName ?? "",
    contactVatNumber: args.contactVatNumber ?? "",
    description: args.description ?? "",
    notes: args.notes ?? "",
    items: args.items.map((item, index) => ({
      sortOrder: index,
      name: item.name,
      description: item.description ?? "",
      quantity: String(item.quantity),
      unitPrice: String(item.unitPrice),
      taxRate: String(item.taxRate),
    })),
  };
}

function safeRevalidate(path: string) {
  try {
    revalidatePath(path);
  } catch {
    // Tool tests run outside Next's request cache context.
  }
}

/**
 * Runs only after the user approved the call: the chat route lists this tool
 * under `toolApproval`, so the SDK pauses before `execute`.
 */
export function createCreateDraftExpenseTool(db: Db, orgId: string) {
  return defineTool({
    description:
      "Create a draft expense after the user explicitly approves it.",
    parameters: createDraftExpenseParameters,
    execute: async (rawArgs) => {
      const args = createDraftExpenseParameters.parse(rawArgs);

      const { expense } = await createDraftExpense(
        db,
        orgId,
        normalizeArgs(args),
      );
      safeRevalidate("/expenses");

      return {
        created: true,
        expenseId: expense.id,
        expenseNumber: expense.expenseNumber,
        total: expense.total,
      };
    },
  });
}
