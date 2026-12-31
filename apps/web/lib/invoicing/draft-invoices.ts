import { z } from "zod";
import { db } from "@/lib/db";
import { createSale } from "@/lib/books";
import { createDraftInvoiceInputSchema, resolveDraft } from "./draft-resolve";
import { toDocumentLines } from "./sale-lines";

export type CreateDraftInvoiceInput = z.infer<
  typeof createDraftInvoiceInputSchema
>;

/** The card shows these three; a draft has no number yet. */
export type DraftInvoiceAnswer = {
  id: string;
  invoiceNumber: string | null;
  total: string;
};

/** A new draft invoice; the card gets its id, no number and the payable total. */
export async function createDraftInvoice(
  orgId: string,
  input: CreateDraftInvoiceInput,
): Promise<{ invoice: DraftInvoiceAnswer }> {
  const { data, fixed, orgDefaultCurrency } = await resolveDraft(
    db,
    orgId,
    input,
  );
  return {
    invoice: await createDraftDocument(orgId, data, {
      ...fixed,
      rateBase: orgDefaultCurrency,
    }),
  };
}

/** The draft as a document; the card gets its id, no number and the payable total. */
async function createDraftDocument(
  orgId: string,
  data: z.infer<typeof createDraftInvoiceInputSchema>,
  fixed: {
    contactId: string;
    dueDate: string;
    currencyCode: string;
    exchangeRate: string;
    rateBase: string;
  },
): Promise<DraftInvoiceAnswer> {
  const made = await db.transaction((tx) =>
    createSale(tx, {
      issue: false,
      document: {
        orgId,
        kind: "invoice",
        origin: "manual",
        contactId: fixed.contactId,
        issueDate: data.issueDate,
        dueDate: fixed.dueDate || null,
        currencyCode: fixed.currencyCode,
        exchangeRate: fixed.exchangeRate,
        rateBase: fixed.rateBase,
        pricesIncludeTax: data.usesInclusiveTax,
        notes: data.notes || null,
        terms: data.terms || null,
        internalNotes: data.internalNotes || null,
        content: { mode: "computed", lines: toDocumentLines(data.items) },
      },
    }),
  );
  return {
    id: made.id,
    invoiceNumber: made.number,
    total: made.totals.payableTotal,
  };
}
