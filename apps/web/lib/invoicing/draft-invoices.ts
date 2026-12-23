import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { contacts, invoices, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { inOrg } from "@/lib/tenancy";
import { addDaysIso } from "@/lib/iso-date";
import { calculateInvoiceTotals } from "@/lib/invoicing/calculations";
import { insertInvoiceLines } from "@/lib/invoicing/invoice-lines";
import { getFxRateWithFallback } from "@/lib/fx";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import { assertProductsInOrg } from "@/lib/security";
import {
  moneyString,
  quantityString,
  taxRateString,
} from "@/lib/validation/money";

const draftInvoiceItemSchema = z.object({
  productId: z.string().uuid().optional().or(z.literal("")),
  sortOrder: z.coerce.number().int().min(0).default(0),
  name: z.string().min(1).max(255),
  description: z.string().optional().default(""),
  quantity: quantityString,
  unitPrice: moneyString,
  unit: z.string().max(50).optional().default(""),
  taxCategory: z.string().max(50).default("standard"),
  taxRate: taxRateString,
});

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
  items: z.array(draftInvoiceItemSchema).min(1),
});

export type CreateDraftInvoiceInput = z.infer<
  typeof createDraftInvoiceInputSchema
>;

/** What `saveDraftInvoice` throws when the contact is not in the org. */
export const CONTACT_NOT_FOUND = "Contact not found";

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

export function parseDraftInvoice(input: unknown): CreateDraftInvoiceInput {
  return createDraftInvoiceInputSchema.parse(input);
}

/**
 * Snapshots the FX rate at save time so historical reports stay stable if ECB
 * revises a published rate. Returns `unsupportedRate` for a currency without
 * a provider rate, and null when the provider has no rate. Calls out to
 * the rate provider: never inside a tenant scope.
 */
export async function draftExchangeRate(
  currencyCode: string,
  orgDefaultCurrency: string,
  issueDate: string,
  unsupportedRate = "1.000000",
): Promise<string | null> {
  if (
    !isSupportedCurrency(currencyCode) ||
    !isSupportedCurrency(orgDefaultCurrency)
  ) {
    return unsupportedRate;
  }
  try {
    const fx = await getFxRateWithFallback(
      new Date(`${issueDate}T00:00:00Z`),
      currencyCode as SupportedCurrencyCode,
      orgDefaultCurrency as SupportedCurrencyCode,
    );
    return fx.rate.toFixed(6);
  } catch {
    return null;
  }
}

/**
 * Assistant entry point: looks up the rate first, then saves the invoice and
 * its lines in one scope.
 */
export async function createDraftInvoice(
  orgId: string,
  input: CreateDraftInvoiceInput,
) {
  const data = parseDraftInvoice(input);
  const [org] = await inOrg(
    { orgId },
    (db) =>
      db
        .select({ defaultCurrency: organisations.defaultCurrency })
        .from(organisations)
        .where(eq(organisations.id, orgId))
        .limit(1),
    { readOnly: true },
  );
  const exchangeRate = await draftExchangeRate(
    data.currencyCode,
    org?.defaultCurrency ?? "EUR",
    data.issueDate,
  );
  if (exchangeRate === null) {
    throw new Error(`No exchange rate available for ${data.currencyCode}`);
  }
  return inOrg({ orgId }, (db) =>
    saveDraftInvoice(db, orgId, data, exchangeRate),
  );
}

/**
 * Writes the draft invoice and its lines on the caller's transaction; a failure
 * leaves neither. Drafts do not reserve an invoice number: it is assigned on
 * the first publish or send.
 */
export async function saveDraftInvoice(
  db: Db,
  orgId: string,
  data: CreateDraftInvoiceInput,
  exchangeRate: string,
) {
  const [contact] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, data.contactId), eq(contacts.orgId, orgId)))
    .limit(1);

  if (!contact) {
    throw new Error(CONTACT_NOT_FOUND);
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

  const [invoice] = await db
    .insert(invoices)
    .values({
      orgId,
      contactId: contact.id,
      invoiceNumber: null,
      issueDate: data.issueDate,
      dueDate: dueDate || null,
      currencyCode: data.currencyCode,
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

  await insertInvoiceLines(db, invoice.id, data.items, data.usesInclusiveTax);

  return { invoice };
}
