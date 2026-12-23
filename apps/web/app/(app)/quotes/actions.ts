"use server";

import { revalidatePath } from "next/cache";
import { authorize, FORBIDDEN, authorizeSession } from "@/lib/permissions";
import { contextForWeb, todayFor } from "@/lib/capabilities";
import {
  quotes,
  quoteItems,
  invoices,
  invoiceItems,
  QUOTE_STATUS,
} from "@opentab/db/schema";
import { eq, and } from "drizzle-orm";
import { db } from "@/lib/db";
import { inOrg } from "@/lib/tenancy";
import { INVOICE_SAVE_FAILED_CODE } from "@/lib/config";
import { createLogger } from "@/lib/logging";
import { z } from "zod";
import { nextSequenceNumbers } from "@/lib/sequences";
import {
  assertContactInOrg,
  assertProductsInOrg,
  CROSS_ORG_ACCESS_ERROR,
} from "@/lib/security";
import {
  calculateLineTotal,
  calculateInvoiceTotals,
} from "@/lib/invoicing/calculations";
import { getFxRateWithFallback } from "@/lib/fx";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import {
  moneyString,
  quantityString,
  taxRateString,
} from "@/lib/validation/money";

const log = createLogger("quotes");

const lineItemSchema = z.object({
  productId: z.string().uuid().optional().or(z.literal("")),
  sortOrder: z.coerce.number().int().min(0),
  name: z.string().min(1).max(255),
  description: z.string().optional().default(""),
  quantity: quantityString,
  unitPrice: moneyString,
  unit: z.string().max(50).optional().default(""),
  taxCategory: z.string().max(50).default("standard"),
  taxRate: taxRateString,
});

const quoteSchema = z.object({
  contactId: z.string().uuid(),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  validUntil: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("")),
  currencyCode: z.string().length(3).default("EUR"),
  usesInclusiveTax: z.coerce.boolean().default(false),
  contactName: z.string().min(1).max(255),
  contactEmail: z.string().email().optional().or(z.literal("")),
  contactVatNumber: z.string().max(50).optional().default(""),
  contactAddress: z.string().optional().default(""),
  notes: z.string().optional().default(""),
  terms: z.string().optional().default(""),
  items: z.array(lineItemSchema).min(1),
});

export async function createQuote(formData: FormData) {
  const session = await authorizeSession("books.write");
  if (!session) return { success: false as const, error: FORBIDDEN };

  let rawItems: unknown;
  try {
    rawItems = JSON.parse((formData.get("items") as string) ?? "[]");
  } catch {
    return { success: false, error: { items: ["Invalid line items data"] } };
  }
  const parsed = quoteSchema.safeParse({
    contactId: formData.get("contactId"),
    issueDate: formData.get("issueDate"),
    validUntil: formData.get("validUntil") || undefined,
    currencyCode: formData.get("currencyCode") ?? "EUR",
    usesInclusiveTax: formData.get("usesInclusiveTax") === "true",
    contactName: formData.get("contactName"),
    contactEmail: formData.get("contactEmail") ?? "",
    contactVatNumber: formData.get("contactVatNumber") ?? "",
    contactAddress: formData.get("contactAddress") ?? "",
    notes: formData.get("notes") ?? "",
    terms: formData.get("terms") ?? "",
    items: rawItems,
  });

  if (!parsed.success) {
    return { success: false, error: parsed.error.flatten().fieldErrors };
  }

  const data = parsed.data;

  // Contact and every line-item productId must belong to the session org before
  // the INSERT.
  try {
    await assertContactInOrg(db, data.contactId, session.org.id);
    const productIds = data.items
      .map((i) => i.productId)
      .filter((id): id is string => !!id);
    await assertProductsInOrg(db, productIds, session.org.id);
  } catch (err) {
    if (err instanceof Error && err.message === CROSS_ORG_ACCESS_ERROR) {
      return {
        success: false,
        error: { _: ["Referenced contact or product not found"] },
      };
    }
    throw err;
  }

  const totals = calculateInvoiceTotals(
    data.items.map((i) => ({
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      taxRate: i.taxRate,
    })),
    data.usesInclusiveTax,
  );

  // Snapshot the FX rate at save time so later ECB revisions do not change
  // historical reports. Identity rate of 1 is explicit when currencies match.
  let exchangeRate = "1.000000";
  if (
    isSupportedCurrency(data.currencyCode) &&
    isSupportedCurrency(session.org.defaultCurrency)
  ) {
    const fx = await getFxRateWithFallback(
      new Date(`${data.issueDate}T00:00:00Z`),
      data.currencyCode as SupportedCurrencyCode,
      session.org.defaultCurrency as SupportedCurrencyCode,
    );
    exchangeRate = fx.rate.toFixed(6);
  }

  // Number, header and items in one transaction, so a failure rolls them back.
  const quote = await db.transaction(async (tx) => {
    const [quoteNumber] = await nextSequenceNumbers(
      tx,
      session.org.id,
      "quote",
      1,
    );
    const [created] = await tx
      .insert(quotes)
      .values({
        orgId: session.org.id,
        contactId: data.contactId,
        quoteNumber,
        issueDate: data.issueDate,
        validUntil: data.validUntil || null,
        currencyCode: data.currencyCode,
        exchangeRate,
        usesInclusiveTax: data.usesInclusiveTax,
        subtotal: totals.subtotal,
        taxAmount: totals.taxAmount,
        total: totals.total,
        contactName: data.contactName,
        contactEmail: data.contactEmail || null,
        contactVatNumber: data.contactVatNumber || null,
        contactAddress: data.contactAddress || null,
        notes: data.notes || null,
        terms: data.terms || null,
      })
      .returning();

    for (const item of data.items) {
      const lineTotals = calculateLineTotal({
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        taxRate: item.taxRate,
        usesInclusiveTax: data.usesInclusiveTax,
      });
      await tx.insert(quoteItems).values({
        quoteId: created.id,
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

    return created;
  });

  revalidatePath("/quotes");
  return { success: true, quote };
}

export async function updateQuote(id: string, formData: FormData) {
  const session = await authorizeSession("books.write");
  if (!session) return { success: false as const, error: FORBIDDEN };

  const [existing] = await db
    .select()
    .from(quotes)
    .where(and(eq(quotes.id, id), eq(quotes.orgId, session.org.id)));

  if (!existing) return { success: false, error: { _: ["Quote not found"] } };
  if (existing.status !== QUOTE_STATUS.DRAFT) {
    return {
      success: false,
      error: { _: ["Only draft quotes can be edited"] },
    };
  }

  let rawItems: unknown;
  try {
    rawItems = JSON.parse((formData.get("items") as string) ?? "[]");
  } catch {
    return { success: false, error: { items: ["Invalid line items data"] } };
  }
  const parsed = quoteSchema.safeParse({
    contactId: formData.get("contactId"),
    issueDate: formData.get("issueDate"),
    validUntil: formData.get("validUntil") || undefined,
    currencyCode: formData.get("currencyCode") ?? "EUR",
    usesInclusiveTax: formData.get("usesInclusiveTax") === "true",
    contactName: formData.get("contactName"),
    contactEmail: formData.get("contactEmail") ?? "",
    contactVatNumber: formData.get("contactVatNumber") ?? "",
    contactAddress: formData.get("contactAddress") ?? "",
    notes: formData.get("notes") ?? "",
    terms: formData.get("terms") ?? "",
    items: rawItems,
  });

  if (!parsed.success) {
    return { success: false, error: parsed.error.flatten().fieldErrors };
  }

  const data = parsed.data;

  // Validate contactId + every line-item productId belong to the
  // session org BEFORE the UPDATE. Mirror of the createQuote guard.
  try {
    await assertContactInOrg(db, data.contactId, session.org.id);
    const productIds = data.items
      .map((i) => i.productId)
      .filter((id): id is string => !!id);
    await assertProductsInOrg(db, productIds, session.org.id);
  } catch (err) {
    if (err instanceof Error && err.message === CROSS_ORG_ACCESS_ERROR) {
      return {
        success: false,
        error: { _: ["Referenced contact or product not found"] },
      };
    }
    throw err;
  }

  const totals = calculateInvoiceTotals(
    data.items.map((i) => ({
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      taxRate: i.taxRate,
    })),
    data.usesInclusiveTax,
  );

  // Refresh the FX snapshot only when currency or issue date changed; otherwise
  // keep the original rate so unrelated edits stay deterministic.
  let nextExchangeRate = existing.exchangeRate;
  const currencyChanged = data.currencyCode !== existing.currencyCode;
  const dateChanged = data.issueDate !== existing.issueDate;
  if (
    (currencyChanged || dateChanged) &&
    isSupportedCurrency(data.currencyCode) &&
    isSupportedCurrency(session.org.defaultCurrency)
  ) {
    const fx = await getFxRateWithFallback(
      new Date(`${data.issueDate}T00:00:00Z`),
      data.currencyCode as SupportedCurrencyCode,
      session.org.defaultCurrency as SupportedCurrencyCode,
    );
    nextExchangeRate = fx.rate.toFixed(6);
  }

  // Header update + delete-then-reinsert items in one transaction, so a
  // failed item insert rolls back the delete.
  await db.transaction(async (tx) => {
    await tx
      .update(quotes)
      .set({
        contactId: data.contactId,
        issueDate: data.issueDate,
        validUntil: data.validUntil || null,
        currencyCode: data.currencyCode,
        exchangeRate: nextExchangeRate,
        usesInclusiveTax: data.usesInclusiveTax,
        subtotal: totals.subtotal,
        taxAmount: totals.taxAmount,
        total: totals.total,
        contactName: data.contactName,
        contactEmail: data.contactEmail || null,
        contactVatNumber: data.contactVatNumber || null,
        contactAddress: data.contactAddress || null,
        notes: data.notes || null,
        terms: data.terms || null,
        updatedAt: new Date(),
      })
      .where(and(eq(quotes.id, id), eq(quotes.orgId, session.org.id)));

    await tx.delete(quoteItems).where(eq(quoteItems.quoteId, id));
    for (const item of data.items) {
      const lineTotals = calculateLineTotal({
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        taxRate: item.taxRate,
        usesInclusiveTax: data.usesInclusiveTax,
      });
      await tx.insert(quoteItems).values({
        quoteId: id,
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
  });

  revalidatePath("/quotes");
  revalidatePath(`/quotes/${id}`);
  return { success: true };
}

export async function sendQuote(id: string) {
  const principal = await authorize("books.write");
  if (!principal) return { success: false as const, error: FORBIDDEN };

  await db
    .update(quotes)
    .set({ status: QUOTE_STATUS.SENT, updatedAt: new Date() })
    .where(and(eq(quotes.id, id), eq(quotes.orgId, principal.orgId)));

  revalidatePath("/quotes");
  revalidatePath(`/quotes/${id}`);
  return { success: true };
}

export async function acceptQuote(id: string) {
  const principal = await authorize("books.write");
  if (!principal) return { success: false as const, error: FORBIDDEN };

  await db
    .update(quotes)
    .set({ status: QUOTE_STATUS.ACCEPTED, updatedAt: new Date() })
    .where(and(eq(quotes.id, id), eq(quotes.orgId, principal.orgId)));

  revalidatePath("/quotes");
  revalidatePath(`/quotes/${id}`);
  return { success: true };
}

export async function rejectQuote(id: string) {
  const principal = await authorize("books.write");
  if (!principal) return { success: false as const, error: FORBIDDEN };

  await db
    .update(quotes)
    .set({ status: QUOTE_STATUS.REJECTED, updatedAt: new Date() })
    .where(and(eq(quotes.id, id), eq(quotes.orgId, principal.orgId)));

  revalidatePath("/quotes");
  revalidatePath(`/quotes/${id}`);
  return { success: true };
}

export async function convertToInvoice(id: string) {
  const session = await authorizeSession("books.write");
  if (!session) return { success: false as const, error: FORBIDDEN };

  const orgId = session.org.id;
  const issueDate = todayFor(await contextForWeb());

  // One transaction: the invoice, its lines and the quote's new status are
  // kept together or not at all. The quote row is locked, so two conversions
  // of the same quote cannot both pass the status check.
  let outcome;
  try {
    outcome = await inOrg({ orgId, userId: session.user.id }, async (tx) => {
      const [quote] = await tx
        .select()
        .from(quotes)
        .where(and(eq(quotes.id, id), eq(quotes.orgId, orgId)))
        .for("update");
      if (!quote) return { error: "Quote not found" };
      if (quote.status !== QUOTE_STATUS.ACCEPTED) {
        return { error: "Only accepted quotes can be converted" };
      }

      const items = await tx
        .select()
        .from(quoteItems)
        .where(eq(quoteItems.quoteId, id));

      // Quote → invoice conversion creates a DRAFT invoice — no number
      // is allocated until the user publishes/sends it.
      const [invoice] = await tx
        .insert(invoices)
        .values({
          orgId,
          contactId: quote.contactId,
          invoiceNumber: null,
          issueDate,
          currencyCode: quote.currencyCode,
          exchangeRate: quote.exchangeRate,
          usesInclusiveTax: quote.usesInclusiveTax,
          subtotal: quote.subtotal,
          taxAmount: quote.taxAmount,
          total: quote.total,
          balance: quote.total,
          contactName: quote.contactName,
          contactEmail: quote.contactEmail,
          contactVatNumber: quote.contactVatNumber,
          contactAddress: quote.contactAddress,
          notes: quote.notes,
          terms: quote.terms,
          quoteId: quote.id,
        })
        .returning();

      if (items.length > 0) {
        await tx.insert(invoiceItems).values(
          items.map((item) => ({
            invoiceId: invoice.id,
            productId: item.productId,
            sortOrder: item.sortOrder,
            name: item.name,
            description: item.description,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            unit: item.unit,
            taxCategory: item.taxCategory,
            taxRate: item.taxRate,
            taxAmount: item.taxAmount,
            lineTotal: item.lineTotal,
          })),
        );
      }

      await tx
        .update(quotes)
        .set({
          status: QUOTE_STATUS.CONVERTED,
          invoiceId: invoice.id,
          updatedAt: new Date(),
        })
        .where(and(eq(quotes.id, id), eq(quotes.orgId, orgId)));
      return { invoiceId: invoice.id };
    });
  } catch (err) {
    log.error("quote conversion failed", {
      orgId,
      quoteId: id,
      errorName: err instanceof Error ? err.name : "Unknown",
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return { success: false, error: INVOICE_SAVE_FAILED_CODE };
  }
  if ("error" in outcome) return { success: false, error: outcome.error };

  revalidatePath("/quotes");
  revalidatePath("/invoices");
  return { success: true, invoiceId: outcome.invoiceId };
}

export async function deleteQuote(id: string) {
  const principal = await authorize("books.write");
  if (!principal) return { success: false as const, error: FORBIDDEN };

  const [quote] = await db
    .select()
    .from(quotes)
    .where(and(eq(quotes.id, id), eq(quotes.orgId, principal.orgId)));

  if (!quote) return { success: false, error: "Quote not found" };
  if (quote.status !== QUOTE_STATUS.DRAFT) {
    return { success: false, error: "Only draft quotes can be deleted" };
  }

  await db
    .delete(quotes)
    .where(and(eq(quotes.id, id), eq(quotes.orgId, principal.orgId)));

  revalidatePath("/quotes");
  return { success: true };
}
