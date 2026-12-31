import { z } from "zod";
import { propose, type ExecutionContext } from "@/lib/capabilities";
import { defaultDueDate, firstNonPositiveQuantity } from "@/lib/books";
import { salesLineSchema } from "@/lib/entities";
import { toDocumentLines } from "@/lib/invoicing";
import { inOrg } from "@/lib/tenancy";
import { defineTool } from "./define-tool";
import { checkDraftAmounts, proposed } from "./draft-lines";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const createDraftInvoiceParameters = z
  .object({
    contactId: z
      .string()
      .uuid()
      .describe("Id of an existing client from search(contact)."),
    issueDate: date,
    dueDate: date
      .optional()
      .describe("Leave out to use the client's payment terms."),
    currencyCode: z.string().length(3).optional(),
    usesInclusiveTax: z.boolean().optional(),
    notes: z.string().optional(),
    terms: z.string().optional(),
    items: z
      .array(
        salesLineSchema.omit({
          sortOrder: true,
          productId: true,
          taxCategory: true,
        }),
      )
      .min(1)
      // The card lists 50 lines; one more would be saved unseen.
      .max(50),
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

/** The arguments as the input of `create_invoice`; a field that was not said is left out. */
function invoiceInput(
  args: z.infer<typeof createDraftInvoiceParameters>,
  baseCurrency: string,
) {
  const said = {
    dueDate: args.dueDate,
    notes: args.notes,
    terms: args.terms,
  };
  return {
    ...Object.fromEntries(Object.entries(said).filter(([, v]) => v)),
    contactId: args.contactId,
    issueDate: args.issueDate,
    currencyCode: args.currencyCode ?? baseCurrency,
    pricesIncludeTax: args.usesInclusiveTax ?? false,
    lines: toDocumentLines(
      args.items.map((item) => ({ ...item, taxCategory: "standard" })),
    ),
  };
}

/** The due date the books give an invoice to this client; none without terms. */
async function dueByTerms(
  ctx: ExecutionContext,
  { contactId, issueDate }: { contactId: string; issueDate: string },
): Promise<string | undefined> {
  const { orgId } = ctx.principal;
  const due = await inOrg(ctx.principal, (db) =>
    defaultDueDate(db, {
      orgId,
      kind: "invoice",
      origin: "manual",
      issuer: "opentab",
      issueDate,
      contactId,
    }),
  );
  return due ?? undefined;
}

/**
 * Proposes a draft invoice. It saves nothing: the person decides on the card of
 * the stored proposal, and that stored input is what runs. It never issues or
 * sends an invoice.
 */
export function createCreateDraftInvoiceTool(ctx: ExecutionContext) {
  return defineTool({
    description:
      "Create a draft invoice. The user gets a card with what will be saved and nothing is saved until they approve it there.",
    parameters: createDraftInvoiceParameters,
    execute: async (rawArgs) => {
      const args = createDraftInvoiceParameters.parse(rawArgs);
      // Proposed, not left to the books: the card edits only what was proposed.
      const dueDate = args.dueDate ?? (await dueByTerms(ctx, args));
      const asked = await propose(
        // An invoice always asks, also when the organisation lets writes run.
        { ...ctx, approvalMode: "manual" },
        "create_invoice",
        invoiceInput({ ...args, dueDate }, ctx.org.baseCurrency),
      );
      return proposed(asked, "Nothing is saved yet.");
    },
  });
}
