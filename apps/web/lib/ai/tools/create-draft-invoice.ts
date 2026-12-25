import { revalidatePath } from "next/cache";
import { defineTool } from "./define-tool";
import { z } from "zod";
import { draftInvoiceLines, checkDraftAmounts } from "./draft-lines";
import { DOCUMENT_READ_KINDS } from "@/lib/documents";
import { firstNonPositiveQuantity } from "@/lib/books";
import { createDraftInvoice } from "@/lib/invoicing/draft-invoices";

const createDraftInvoiceParameters = z
  .object({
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
    items: draftInvoiceLines,
  })
  .superRefine(checkDraftAmounts)
  .superRefine((data, ctx) => {
    // A document line needs a quantity above 0; the old table took 0, so only a draft that becomes a document is refused.
    if (!DOCUMENT_READ_KINDS.includes("invoice")) return;
    const line = firstNonPositiveQuantity(data.items);
    if (line !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["items", line - 1, "quantity"],
        message: "must be above 0",
      });
    }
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
    internalNotes: "",
    items: args.items.map((item, index) => ({
      sortOrder: index,
      name: item.name,
      description: item.description ?? "",
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      unit: item.unit ?? "",
      taxCategory: "standard",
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
export function createCreateDraftInvoiceTool(orgId: string) {
  return defineTool({
    description:
      "Create a draft invoice after the user explicitly approves it.",
    parameters: createDraftInvoiceParameters,
    execute: async (rawArgs) => {
      const args = createDraftInvoiceParameters.parse(rawArgs);

      const { invoice } = await createDraftInvoice(
        orgId,
        normalizeArgs(args),
        DOCUMENT_READ_KINDS,
      );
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
