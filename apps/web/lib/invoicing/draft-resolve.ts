import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { contacts, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { computeDocument } from "@/lib/books";
import {
  organisationCountry,
  selectContactsWithVat,
  withVatNumber,
} from "@/lib/contacts";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import { salesLineSchema } from "@/lib/entities";
import { getFxRateWithFallback } from "@/lib/fx";
import { addDaysIso } from "@/lib/iso-date";
import { assertProductsInOrg, ContactNotFoundError } from "@/lib/security";
import { toDocumentLines } from "./sale-lines";

/** The arguments of a draft invoice as the assistant sends them. */
export const draftInvoiceArgs = z.object({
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
  items: z
    .array(
      salesLineSchema.omit({
        sortOrder: true,
        productId: true,
        taxCategory: true,
      }),
    )
    .min(1),
});

/** The arguments as the writer takes them; the card's preview reads the same. */
export function draftInvoiceInput(args: z.infer<typeof draftInvoiceArgs>) {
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
      taxCategory: "standard" as const,
      taxRate: item.taxRate,
    })),
  };
}

export const createDraftInvoiceInputSchema = z.object({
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

type RateOf = (
  issueDate: string,
  from: SupportedCurrencyCode,
  to: SupportedCurrencyCode,
) => number | Promise<number>;

const fetchedRate: RateOf = async (issueDate, from, to) =>
  (await getFxRateWithFallback(new Date(`${issueDate}T00:00:00Z`), from, to))
    .rate;

/** What the input does not state and the save fills in. */
export async function resolveDraft(
  db: Db,
  orgId: string,
  input: CreateDraftInvoiceInput,
  /** Looks the rate up; a caller inside a transaction passes one it already has. */
  rateOf: RateOf = fetchedRate,
) {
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
    const rate = await rateOf(
      data.issueDate,
      resolvedCurrency as SupportedCurrencyCode,
      orgDefaultCurrency as SupportedCurrencyCode,
    );
    exchangeRate = rate.toFixed(6);
  }

  return {
    data,
    orgDefaultCurrency,
    fixed: {
      contactId: contact.id,
      dueDate,
      currencyCode: resolvedCurrency,
      exchangeRate,
    },
  };
}

/** What `createDraftInvoice` would save for this input; writes nothing. */
export async function previewDraftInvoice(
  db: Db,
  orgId: string,
  input: CreateDraftInvoiceInput,
  /** The rate already looked up; without one, it is looked up here. */
  rate?: string,
) {
  const { data, fixed, orgDefaultCurrency } = await resolveDraft(
    db,
    orgId,
    input,
    rate === undefined ? undefined : () => Number(rate),
  );
  const { totals } = computeDocument({
    currency: fixed.currencyCode,
    pricesIncludeTax: data.usesInclusiveTax,
    lines: toDocumentLines(data.items).map((l, i) => ({
      ...l,
      position: i + 1,
    })),
  });
  return {
    dueDate: fixed.dueDate || null,
    currency: fixed.currencyCode,
    baseCurrency: orgDefaultCurrency,
    exchangeRate: fixed.exchangeRate,
    netTotal: totals.taxExclusiveTotal,
    vatTotal: totals.vatTotal,
    total: totals.payableTotal,
  };
}
