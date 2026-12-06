import { revalidatePath } from "next/cache";
import { defineTool } from "./define-tool";
import { z } from "zod";
import { createDraftInvoice } from "@/lib/invoicing/draft-invoices";

const createDraftInvoiceParameters = z.object({
  contactId: z.string().uuid(),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  currencyCode: z.string().length(3).optional(),
  usesInclusiveTax: z.boolean().optional(),
  notes: z.string().optional(),
  terms: z.string().optional(),
  internalNotes: z.string().optional(),
  items: z.array(
    z.object({
      name: z.string().min(1).max(255),
      description: z.string().optional(),
      quantity: z.number().positive(),
      unitPrice: z.number().nonnegative(),
      unit: z.string().optional(),
      taxCategory: z.string().optional(),
      taxRate: z.number().nonnegative(),
    }),
  ),
});

function normalizeArgs(args: z.infer<typeof createDraftInvoiceParameters>) {
  return {
    contactId: args.contactId,
    issueDate: args.issueDate,
    dueDate: args.dueDate ?? "",
    currencyCode: args.currencyCode ?? "EUR",
    usesInclusiveTax: args.usesInclusiveTax ?? false,
    notes: args.notes ?? "",
    terms: args.terms ?? "",
    internalNotes: args.internalNotes ?? "",
    items: args.items.map((item, index) => ({
      sortOrder: index,
      name: item.name,
      description: item.description ?? "",
      quantity: String(item.quantity),
      unitPrice: String(item.unitPrice),
      unit: item.unit ?? "",
      taxCategory: item.taxCategory ?? "standard",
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
export function createCreateDraftInvoiceTool(orgId: string) {
  return defineTool({
    description:
      "Create a draft invoice after the user explicitly approves it.",
    parameters: createDraftInvoiceParameters,
    execute: async (rawArgs) => {
      const args = createDraftInvoiceParameters.parse(rawArgs);

      const { invoice } = await createDraftInvoice(orgId, normalizeArgs(args));
      safeRevalidate("/invoices");

      return {
        created: true,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        total: invoice.total,
      };
    },
  });
}
