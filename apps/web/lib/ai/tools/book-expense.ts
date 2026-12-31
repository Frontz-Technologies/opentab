import { z } from "zod";
import { propose, type ExecutionContext } from "@/lib/capabilities";
import { firstNonPositiveQuantity } from "@/lib/books";
import { toDocumentLines } from "@/lib/invoicing";
import { defineTool } from "./define-tool";
import { draftExpenseLines, checkDraftAmounts } from "./draft-lines";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const bookExpenseParameters = z
  .object({
    contactId: z
      .string()
      .uuid()
      .optional()
      .describe(
        "Id of an existing supplier from search(contact). Send it alone: leave out contactName and contactVatNumber then.",
      ),
    expenseDate: date,
    paymentDate: date
      .optional()
      .describe(
        "The day it was paid. Send it only when the user said it is paid and gave the day; never guess it. With it, approving also records the full amount as paid on that day. Without it the expense is unpaid.",
      ),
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
  // The card shows the linked contact's own name, so the saved bill must not
  // carry another name or tax number.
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
  .superRefine((args, ctx) => {
    // Somebody must be owed an unpaid bill.
    if (args.paymentDate || args.contactId || args.contactName?.trim()) return;
    ctx.addIssue({
      code: "custom",
      path: ["contactName"],
      message: "an unpaid expense needs a supplier: ask the user who it is",
    });
  })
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

/** The arguments as the input of `create_bill`; a field that was not said is left out. */
function billInput(
  args: z.infer<typeof bookExpenseParameters>,
  baseCurrency: string,
) {
  const said = {
    contactId: args.contactId,
    counterpartyName: args.contactName,
    counterpartyTaxId: args.contactVatNumber,
    number: args.supplierInvoiceNumber,
    paidOn: args.paymentDate,
    // Printed on the document; `internalNotes` stays inside.
    notes: args.description,
    internalNotes: args.notes,
  };
  return {
    ...Object.fromEntries(Object.entries(said).filter(([, v]) => v)),
    issueDate: args.expenseDate,
    currencyCode: args.currencyCode ?? baseCurrency,
    pricesIncludeTax: args.usesInclusiveTax ?? false,
    lines: toDocumentLines(
      args.items.map((item) => ({ ...item, taxCategory: "standard" })),
    ),
  };
}

/**
 * Proposes a supplier bill. It books nothing: the person decides on the card of
 * the stored proposal, and that stored input is what runs.
 */
export function createBookExpenseTool(ctx: ExecutionContext) {
  return defineTool({
    description:
      "Book an expense (a supplier bill). The user gets a card with what will be booked and nothing is saved until they approve it there. With paymentDate, approving also records the full amount as paid on that date.",
    parameters: bookExpenseParameters,
    execute: async (rawArgs) => {
      const args = bookExpenseParameters.parse(rawArgs);
      // Money always asks, also when the organisation lets other writes run.
      const asked = await propose(
        { ...ctx, approvalMode: "manual" },
        "create_bill",
        billInput(args, ctx.org.baseCurrency),
      );
      if (asked.status === "failed") {
        const { code, message } = asked.error;
        return { error: { code, message } };
      }
      if (asked.status !== "pending") {
        throw new Error("The expense could not be proposed.");
      }
      return {
        proposalId: asked.id,
        status: "waiting_for_approval",
        note: "Nothing is booked yet. The user decides on the card; do not say it is booked.",
      };
    },
  });
}
