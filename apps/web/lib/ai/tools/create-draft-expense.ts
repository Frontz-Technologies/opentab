import { revalidatePath } from "next/cache";
import { defineTool } from "./define-tool";
import { z } from "zod";
import type { Db } from "@opentab/db";
import { draftExpenseLines, checkDraftAmounts } from "./draft-lines";
import { createDraftExpense } from "@/lib/expenses/draft-expenses";

const createDraftExpenseParameters = z
  .object({
    contactId: z
      .string()
      .uuid()
      .optional()
      .describe(
        "Id of an existing supplier from search_contacts. Send it alone: leave out contactName and contactVatNumber then.",
      ),
    categoryId: z.string().uuid().optional(),
    expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    paymentDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    currencyCode: z.string().length(3).optional(),
    usesInclusiveTax: z.boolean().optional(),
    supplierInvoiceNumber: z.string().optional(),
    contactName: z
      .string()
      .max(255)
      .optional()
      .describe(
        "Supplier name when no contact was found. Not together with contactId.",
      ),
    contactVatNumber: z
      .string()
      .max(50)
      .optional()
      .describe("Supplier tax number. Not together with contactId."),
    description: z.string().optional(),
    notes: z.string().optional(),
    items: draftExpenseLines,
  })
  // The card shows the linked contact's own name, so the saved expense must
  // not carry another name or tax number.
  .superRefine((args, ctx) => {
    if (!args.contactId) return;
    for (const field of ["contactName", "contactVatNumber"] as const) {
      if (args[field] !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message:
            "cannot be sent together with contactId: the linked contact's own name and tax number are used. Leave it out",
        });
      }
    }
  })
  .superRefine(checkDraftAmounts);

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
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      taxRate: item.taxRate,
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
