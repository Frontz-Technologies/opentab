import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  type Invoice,
  contacts,
  invoices,
  invoiceItems,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  organisationCountry,
  selectContactsWithVat,
  withVatNumber,
} from "@/lib/contacts";
import { addDaysIso } from "@/lib/iso-date";
import {
  calculateInvoiceTotals,
  calculateLineTotal,
} from "@/lib/invoicing/calculations";
import { getFxRateWithFallback } from "@/lib/fx";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import { assertProductsInOrg, ContactNotFoundError } from "@/lib/security";
import { salesLineSchema } from "@/lib/entities";
import { createSale, type Kind } from "@/lib/books";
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

function formatContactAddress(contact: {
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  postalCode: string | null;
}) {
  return [
    contact.addressLine1,
    contact.addressLine2,
    contact.city,
    contact.postalCode,
  ]
    .filter(Boolean)
    .join(", ");
}

/** The card shows these three; a draft has no number yet. */
export type DraftInvoiceAnswer = {
  id: string;
  invoiceNumber: string | null;
  total: string;
};

/**
 * The screens call it with two arguments and get the old row. The assistant
 * tool passes the switch (`DOCUMENT_READ_KINDS`): with invoices on, the draft
 * is a document and the card gets the same three fields.
 */
export async function createDraftInvoice(
  orgId: string,
  input: CreateDraftInvoiceInput,
): Promise<{ invoice: Invoice }>;
export async function createDraftInvoice(
  orgId: string,
  input: CreateDraftInvoiceInput,
  documentKinds: readonly Kind[],
): Promise<{ invoice: DraftInvoiceAnswer }>;
export async function createDraftInvoice(
  orgId: string,
  input: CreateDraftInvoiceInput,
  documentKinds: readonly Kind[] = [],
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

  const totals = calculateInvoiceTotals(
    data.items.map((item) => ({
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      taxRate: item.taxRate,
    })),
    data.usesInclusiveTax,
  );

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

  if (documentKinds.includes("invoice")) {
    return {
      invoice: await createDraftDocument(orgId, data, {
        contactId: contact.id,
        dueDate,
        currencyCode: resolvedCurrency,
        exchangeRate,
      }),
    };
  }

  // Drafts do not reserve an invoice number. The number is assigned
  // on the first publish/send via assignDocumentNumber.
  const [invoice] = await db
    .insert(invoices)
    .values({
      orgId,
      contactId: contact.id,
      invoiceNumber: null,
      issueDate: data.issueDate,
      dueDate: dueDate || null,
      currencyCode: resolvedCurrency,
      exchangeRate,
      usesInclusiveTax: data.usesInclusiveTax,
      subtotal: totals.subtotal,
      taxAmount: totals.taxAmount,
      total: totals.total,
      balance: totals.total,
      contactName: contact.displayName,
      contactEmail: contact.email || null,
      contactVatNumber: contact.vatNumber || null,
      contactAddress: formatContactAddress(contact) || null,
      notes: data.notes || null,
      terms: data.terms || null,
      internalNotes: data.internalNotes || null,
    })
    .returning();

  for (const item of data.items) {
    const lineTotals = calculateLineTotal({
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      taxRate: item.taxRate,
      usesInclusiveTax: data.usesInclusiveTax,
    });

    await db.insert(invoiceItems).values({
      invoiceId: invoice.id,
      productId: item.productId || null,
      sortOrder: item.sortOrder,
      name: item.name,
      description: item.description || null,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      unit: item.unit || null,
      taxCategory: item.taxCategory,
      taxRate: item.taxRate,
      taxAmount: lineTotals.taxAmount,
      lineTotal: lineTotals.lineTotal,
    });
  }

  return { invoice };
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
