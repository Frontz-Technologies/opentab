import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { contacts, organisations } from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  organisationCountry,
  selectContactsWithVat,
  withVatNumber,
} from "@/lib/contacts";
import { addDaysIso } from "@/lib/iso-date";
import { getFxRateWithFallback } from "@/lib/fx";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import { assertProductsInOrg, ContactNotFoundError } from "@/lib/security";
import { salesLineSchema } from "@/lib/entities";
import { createSale } from "@/lib/books";
import { toDocumentLines } from "./sale-lines";

const createDraftInvoiceInputSchema = z.object({
  contactId: z.string().uuid(),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("")),
  currencyCode: z.string().length(3).default("EUR"),
  usesInclusiveTax: z.coerce.boolean().default(false),
  notes: z.string().optional().default(""),
  terms: z.string().optional().default(""),
  internalNotes: z.string().optional().default(""),
  items: z.array(salesLineSchema).min(1),
});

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
  const data = createDraftInvoiceInputSchema.parse(input);
  const [contact] = await selectContactsWithVat(
    db,
    await organisationCountry(db, orgId),
  )
    .where(and(eq(contacts.id, data.contactId), eq(contacts.orgId, orgId)))
    .limit(1)
    .then((rows) => rows.map(withVatNumber));

  if (!contact) {
    throw new ContactNotFoundError();
  }

  // Zod accepts any UUID for productId; this batch check stops a cross-org id
  // from tripping the FK or linking to another org's product.
  const productIds = data.items
    .map((i) => i.productId)
    .filter((id): id is string => !!id);
  await assertProductsInOrg(db, productIds, orgId);

  const dueDate =
    data.dueDate ||
    (contact.defaultPaymentTerms
      ? addDaysIso(data.issueDate, contact.defaultPaymentTerms)
      : "");

  const resolvedCurrency =
    data.currencyCode || contact.defaultCurrency || "EUR";

  // Snapshot the FX rate at save time so historical reports stay stable if ECB
  // revises a published rate.
  const [org] = await db
    .select({ defaultCurrency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId))
    .limit(1);
  const orgDefaultCurrency = org?.defaultCurrency ?? "EUR";

  let exchangeRate = "1.000000";
  if (
    isSupportedCurrency(resolvedCurrency) &&
    isSupportedCurrency(orgDefaultCurrency)
  ) {
    const fx = await getFxRateWithFallback(
      new Date(`${data.issueDate}T00:00:00Z`),
      resolvedCurrency as SupportedCurrencyCode,
      orgDefaultCurrency as SupportedCurrencyCode,
    );
    exchangeRate = fx.rate.toFixed(6);
  }

  return {
    invoice: await createDraftDocument(orgId, data, {
      contactId: contact.id,
      dueDate,
      currencyCode: resolvedCurrency,
      exchangeRate,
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
