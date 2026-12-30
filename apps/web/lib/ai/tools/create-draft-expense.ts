import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { contacts } from "@opentab/db/schema";
import type { ExecutionContext } from "@/lib/capabilities";
import { firstNonPositiveQuantity } from "@/lib/books";
import { toDocumentLines } from "@/lib/invoicing";
import { ContactNotFoundError } from "@/lib/security";
import { defineTool } from "./define-tool";
import { draftExpenseLines, checkDraftAmounts } from "./draft-lines";
import { runApproved } from "./run-approved";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const createDraftExpenseParameters = z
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
        "The day it was paid. Send it only when the user said it is paid and gave the day; never guess it. Without it the bill is unpaid.",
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
function billInput(args: z.infer<typeof createDraftExpenseParameters>) {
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
    currencyCode: args.currencyCode ?? "EUR",
    pricesIncludeTax: args.usesInclusiveTax ?? false,
    lines: toDocumentLines(
      args.items.map((item) => ({ ...item, taxCategory: "standard" })),
    ),
  };
}

/** The card showed this contact; one that is gone since is a refusal the chat names. */
async function assertContactStillThere(ctx: ExecutionContext, id: string) {
  const [found] = await ctx.db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.orgId, ctx.principal.orgId)));
  if (!found) throw new ContactNotFoundError();
}

function safeRevalidate(path: string) {
  try {
    revalidatePath(path);
  } catch {
    // Tool tests run outside Next's request cache context.
  }
}

/**
 * Books a supplier bill. Runs only after the user approved the call: the chat
 * route lists this tool under `toolApproval`, so the SDK pauses before
 * `execute`.
 */
export function createCreateDraftExpenseTool(ctx: ExecutionContext) {
  return defineTool({
    description:
      "Create a draft expense after the user explicitly approves it.",
    parameters: createDraftExpenseParameters,
    execute: async (rawArgs) => {
      const args = createDraftExpenseParameters.parse(rawArgs);
      if (args.contactId) await assertContactStillThere(ctx, args.contactId);
      const bill = await runApproved<{
        id: string;
        number: string | null;
        totals: { payableTotal: string };
      }>(ctx, "create_bill", billInput(args));
      safeRevalidate("/expenses");

      return {
        created: true,
        expenseId: bill.id,
        expenseNumber: bill.number,
        total: bill.totals.payableTotal,
      };
    },
  });
}
