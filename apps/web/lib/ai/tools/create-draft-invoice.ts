import { revalidatePath } from "next/cache";
import { defineTool } from "./define-tool";
import { checkDraftAmounts } from "./draft-lines";
import { firstNonPositiveQuantity } from "@/lib/books";
import { createDraftInvoice } from "@/lib/invoicing/draft-invoices";
import {
  draftInvoiceArgs,
  draftInvoiceInput,
} from "@/lib/invoicing/draft-resolve";

const createDraftInvoiceParameters = draftInvoiceArgs
  .superRefine(checkDraftAmounts)
  .superRefine((data, ctx) => {
    // A document line needs a quantity above 0.
    const line = firstNonPositiveQuantity(data.items);
    if (line !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["items", line - 1, "quantity"],
        message: "must be above 0",
      });
    }
  });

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
        draftInvoiceInput(args),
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
