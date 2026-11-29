"use server";

import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/session";
import {
  recurringInvoices,
  recurringInvoiceItems,
  RECURRING_STATUS,
} from "@opentab/db/schema";
import { eq, and } from "drizzle-orm";
import { db } from "@/lib/db";
import { z } from "zod";
import { calculateLineTotal } from "@/lib/invoicing/calculations";
import {
  assertContactInOrg,
  assertProductsInOrg,
  CROSS_ORG_ACCESS_ERROR,
} from "@/lib/security/assert-same-org";
import {
  moneyString,
  quantityString,
  taxRateString,
} from "@/lib/validation/money";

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

const recurringSchema = z.object({
  contactId: z.string().uuid(),
  frequency: z.coerce.number().int().min(1).max(7),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("")),
  nextSendDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  remainingCycles: z.coerce.number().int().min(0).optional(),
  autoSend: z.coerce.boolean().default(false),
  usesInclusiveTax: z.coerce.boolean().default(false),
  currencyCode: z.string().length(3).default("EUR"),
  notes: z.string().optional().default(""),
  terms: z.string().optional().default(""),
  items: z.array(lineItemSchema).min(1),
});

export async function createRecurring(formData: FormData) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  let rawItems: unknown;
  try {
    rawItems = JSON.parse((formData.get("items") as string) ?? "[]");
  } catch {
    return { success: false, error: { items: ["Invalid line items data"] } };
  }
  const parsed = recurringSchema.safeParse({
    contactId: formData.get("contactId"),
    frequency: formData.get("frequency"),
    startDate: formData.get("startDate"),
    endDate: formData.get("endDate") || undefined,
    nextSendDate: formData.get("nextSendDate") || formData.get("startDate"),
    remainingCycles: formData.get("remainingCycles") || undefined,
    autoSend: formData.get("autoSend") === "true",
    usesInclusiveTax: formData.get("usesInclusiveTax") === "true",
    currencyCode: formData.get("currencyCode") ?? "EUR",
    notes: formData.get("notes") ?? "",
    terms: formData.get("terms") ?? "",
    items: rawItems,
  });

  if (!parsed.success) {
    return { success: false, error: parsed.error.flatten().fieldErrors };
  }

  const data = parsed.data;

  // Validate contactId + every line-item productId belong to the
  // session org BEFORE the INSERT. The Zod schema accepts any UUID;
  // without these guards a cross-org id would either trip the FK
  // constraint (opaque) or, for productId, silently link the line
  // to another org's product.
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

  // Header + N item rows in a single transaction so a failing item
  // insert rolls back the header instead of leaving a recurring
  // invoice with missing items.
  const recurring = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(recurringInvoices)
      .values({
        orgId: session.org.id,
        contactId: data.contactId,
        frequency: data.frequency,
        startDate: data.startDate,
        endDate: data.endDate || null,
        nextSendDate: data.nextSendDate,
        remainingCycles: data.remainingCycles ?? null,
        autoSend: data.autoSend,
        usesInclusiveTax: data.usesInclusiveTax,
        currencyCode: data.currencyCode,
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
      await tx.insert(recurringInvoiceItems).values({
        recurringInvoiceId: created.id,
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

  revalidatePath("/recurring");
  return { success: true, recurring };
}

export async function updateRecurring(id: string, formData: FormData) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  // Pre-check the recurring invoice belongs to this org BEFORE
  // touching its line items. Without this guard, a cross-org id would
  // no-op the parent UPDATE (which is correctly scoped) but the
  // subsequent `delete(recurringInvoiceItems).where(recurringInvoiceId
  // = id)` would still wipe another org's items, since
  // recurringInvoiceItems has no orgId column. Mirror of the
  // updateInvoice / updateCreditNote pre-check shape.
  const [existing] = await db
    .select()
    .from(recurringInvoices)
    .where(
      and(
        eq(recurringInvoices.id, id),
        eq(recurringInvoices.orgId, session.org.id),
      ),
    );
  if (!existing) {
    return { success: false, error: { _: ["Recurring invoice not found"] } };
  }

  let rawItems: unknown;
  try {
    rawItems = JSON.parse((formData.get("items") as string) ?? "[]");
  } catch {
    return { success: false, error: { items: ["Invalid line items data"] } };
  }
  const parsed = recurringSchema.safeParse({
    contactId: formData.get("contactId"),
    frequency: formData.get("frequency"),
    startDate: formData.get("startDate"),
    endDate: formData.get("endDate") || undefined,
    nextSendDate: formData.get("nextSendDate") || formData.get("startDate"),
    remainingCycles: formData.get("remainingCycles") || undefined,
    autoSend: formData.get("autoSend") === "true",
    usesInclusiveTax: formData.get("usesInclusiveTax") === "true",
    currencyCode: formData.get("currencyCode") ?? "EUR",
    notes: formData.get("notes") ?? "",
    terms: formData.get("terms") ?? "",
    items: rawItems,
  });

  if (!parsed.success) {
    return { success: false, error: parsed.error.flatten().fieldErrors };
  }

  const data = parsed.data;

  // Validate contactId + every line-item productId belong to the
  // session org BEFORE the UPDATE. Mirror of createRecurring — same
  // guards, same shape.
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

  // Header update + delete-then-reinsert items in one transaction so a
  // failing item insert cannot leave the recurring invoice with its
  // old items deleted.
  await db.transaction(async (tx) => {
    await tx
      .update(recurringInvoices)
      .set({
        contactId: data.contactId,
        frequency: data.frequency,
        startDate: data.startDate,
        endDate: data.endDate || null,
        nextSendDate: data.nextSendDate,
        remainingCycles: data.remainingCycles ?? null,
        autoSend: data.autoSend,
        usesInclusiveTax: data.usesInclusiveTax,
        currencyCode: data.currencyCode,
        notes: data.notes || null,
        terms: data.terms || null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(recurringInvoices.id, id),
          eq(recurringInvoices.orgId, session.org.id),
        ),
      );

    // recurringInvoiceItems has no orgId column; the L<pre-check> guard
    // above ensures `id` is session-verified before this DELETE runs.
    await tx
      .delete(recurringInvoiceItems)
      .where(eq(recurringInvoiceItems.recurringInvoiceId, id));
    for (const item of data.items) {
      const lineTotals = calculateLineTotal({
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        taxRate: item.taxRate,
        usesInclusiveTax: data.usesInclusiveTax,
      });
      await tx.insert(recurringInvoiceItems).values({
        recurringInvoiceId: id,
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

  revalidatePath("/recurring");
  revalidatePath(`/recurring/${id}`);
  return { success: true };
}

export async function pauseRecurring(id: string) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  await db
    .update(recurringInvoices)
    .set({ status: RECURRING_STATUS.PAUSED, updatedAt: new Date() })
    .where(
      and(
        eq(recurringInvoices.id, id),
        eq(recurringInvoices.orgId, session.org.id),
      ),
    );

  revalidatePath("/recurring");
  revalidatePath(`/recurring/${id}`);
  return { success: true };
}

export async function resumeRecurring(id: string) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  await db
    .update(recurringInvoices)
    .set({ status: RECURRING_STATUS.ACTIVE, updatedAt: new Date() })
    .where(
      and(
        eq(recurringInvoices.id, id),
        eq(recurringInvoices.orgId, session.org.id),
      ),
    );

  revalidatePath("/recurring");
  revalidatePath(`/recurring/${id}`);
  return { success: true };
}

export async function deleteRecurring(id: string) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  await db
    .delete(recurringInvoices)
    .where(
      and(
        eq(recurringInvoices.id, id),
        eq(recurringInvoices.orgId, session.org.id),
      ),
    );

  revalidatePath("/recurring");
  return { success: true };
}
