"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray } from "drizzle-orm";
import { getSession } from "@/lib/session";
import { db } from "@/lib/db";
import {
  creditNotes,
  creditNoteItems,
  CREDIT_NOTE_STATUS,
  createCreditNoteSchema,
  updateCreditNoteSchema,
  ACTIVITY_TYPE,
  ENTITY_TYPE,
} from "@/lib/entities";
import { contacts } from "@opentab/db/schema";
import {
  checkCreditAgainstInvoice,
  CREDIT_CHECK_CODE,
  deleteCreditNoteRow,
  EXTERNAL_CREDIT_NOTE_CODE,
  EXTERNAL_CREDIT_NOTE_REFUSAL,
  EXTERNAL_INVOICE_CODE,
  isExternalCreditNote,
  isExternalParent,
  lockCreditNoteForTransition,
} from "@/lib/invoicing";
import {
  calculateInvoiceTotals,
  calculateLineTotal,
} from "@/lib/invoicing/calculations";
import { getFxRateWithFallback } from "@/lib/fx";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import { assignCreditNoteNumberIfMissing } from "@/lib/invoicing/credit-note-numbering";
import { recordActivity } from "@/lib/activities/record";
import { submitCreditNoteThroughPlugins } from "@/lib/country/submit-credit-note";
import { createLogger } from "@/lib/logging";
import {
  assertContactInOrg,
  assertInvoiceInOrg,
  assertProductsInOrg,
  CROSS_ORG_ACCESS_ERROR,
} from "@/lib/security";

const log = createLogger("credit-notes");

/** Form-action error for a refused invoice check: code plus the room left. */
function creditRefusal(result: { code: string; remaining?: string }) {
  return {
    success: false as const,
    error: {
      _: [result.code],
      ...(result.remaining !== undefined && { remaining: [result.remaining] }),
    },
  };
}

export async function createCreditNote(formData: FormData) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  const orgId = session.org.id;
  log.info("credit note creation started", { orgId });

  let rawItems: unknown;
  try {
    rawItems = JSON.parse((formData.get("items") as string) ?? "[]");
  } catch {
    return { success: false, error: { items: ["Invalid line items data"] } };
  }

  const parsed = createCreditNoteSchema.safeParse({
    contactId: formData.get("contactId"),
    invoiceId: formData.get("invoiceId") || undefined,
    issueDate: formData.get("issueDate"),
    currencyCode: formData.get("currencyCode") ?? "EUR",
    usesInclusiveTax: formData.get("usesInclusiveTax") === "true",
    contactName: formData.get("contactName"),
    contactEmail: formData.get("contactEmail") ?? "",
    contactVatNumber: formData.get("contactVatNumber") ?? "",
    contactAddress: formData.get("contactAddress") ?? "",
    reason: formData.get("reason"),
    reasonNote: formData.get("reasonNote") ?? "",
    notes: formData.get("notes") ?? "",
    terms: formData.get("terms") ?? "",
    items: rawItems,
  });

  if (!parsed.success) {
    return { success: false, error: parsed.error.flatten().fieldErrors };
  }

  const data = parsed.data;
  const totals = calculateInvoiceTotals(
    data.items.map((i) => ({
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      taxRate: i.taxRate,
    })),
    data.usesInclusiveTax,
  );

  const [contact] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, data.contactId), eq(contacts.orgId, orgId)));
  if (!contact) {
    return { success: false, error: { contactId: ["Contact not found"] } };
  }

  // Validate the optional invoiceId + every line-item productId
  // belong to the session org BEFORE the INSERT. The Zod schema
  // accepts any UUID; without these guards a cross-org id would
  // either trip the FK constraint (opaque) or, for productId,
  // silently link the line to another org's product. contactId is
  // already same-org-scoped by the SELECT above.
  try {
    if (data.invoiceId) {
      await assertInvoiceInOrg(db, data.invoiceId, orgId);
    }
    const productIds = data.items
      .map((i) => i.productId)
      .filter((id): id is string => !!id);
    await assertProductsInOrg(db, productIds, orgId);
  } catch (err) {
    if (err instanceof Error && err.message === CROSS_ORG_ACCESS_ERROR) {
      return {
        success: false,
        error: { _: ["Referenced invoice or product not found"] },
      };
    }
    throw err;
  }
  if (data.invoiceId && (await isExternalParent(orgId, data.invoiceId))) {
    return { success: false, error: { _: [EXTERNAL_INVOICE_CODE] } };
  }
  if (data.invoiceId) {
    const check = await checkCreditAgainstInvoice(db, {
      orgId,
      invoiceId: data.invoiceId,
      contactId: data.contactId,
      currencyCode: data.currencyCode,
      newTotal: totals.total,
    });
    if (!check.ok) return creditRefusal(check);
  }

  // Snapshot the FX rate at save time so historical reports stay
  // stable even if ECB later revises a published rate. When the
  // credit-note currency matches the org default currency, getFxRate's
  // identity branch returns 1 — kept explicit so the fallthrough is
  // obvious to future readers.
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

  // Header + N item rows in a single transaction so a mid-loop
  // failure (e.g. numeric overflow on an item) rolls back the header
  // and the user is not left with a half-built credit note.
  const creditNote = await db.transaction(async (tx) => {
    const [cn] = await tx
      .insert(creditNotes)
      .values({
        orgId,
        contactId: data.contactId,
        invoiceId: data.invoiceId || null,
        issueDate: data.issueDate,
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
        reason: data.reason,
        reasonNote: data.reasonNote || null,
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
      await tx.insert(creditNoteItems).values({
        creditNoteId: cn.id,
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

    return cn;
  });

  await recordActivity({
    orgId,
    entityType: ENTITY_TYPE.CREDIT_NOTE,
    entityId: creditNote.id,
    userId: session.user.id,
    type: ACTIVITY_TYPE.CREDIT_NOTE_CREATED,
    payload: {
      status: CREDIT_NOTE_STATUS.DRAFT,
      total: creditNote.total,
      currency: creditNote.currencyCode,
      reason: data.reason,
      invoiceId: data.invoiceId || null,
    },
  });

  log.info("credit note created", {
    orgId,
    creditNoteId: creditNote.id,
    invoiceId: data.invoiceId || null,
  });

  revalidatePath("/credit-notes");
  return { success: true, creditNote };
}

export async function updateCreditNote(id: string, formData: FormData) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  const orgId = session.org.id;

  const [existing] = await db
    .select()
    .from(creditNotes)
    .where(and(eq(creditNotes.id, id), eq(creditNotes.orgId, orgId)));
  if (!existing) {
    return { success: false, error: { _: ["Credit note not found"] } };
  }
  if (isExternalCreditNote(existing)) {
    return { success: false, error: { _: [EXTERNAL_CREDIT_NOTE_CODE] } };
  }
  if (existing.status !== CREDIT_NOTE_STATUS.DRAFT) {
    return {
      success: false,
      error: { _: ["Only draft credit notes can be edited"] },
    };
  }

  let rawItems: unknown;
  try {
    rawItems = JSON.parse((formData.get("items") as string) ?? "[]");
  } catch {
    return { success: false, error: { items: ["Invalid line items data"] } };
  }
  const parsed = updateCreditNoteSchema.safeParse({
    contactId: formData.get("contactId"),
    invoiceId: formData.get("invoiceId") || undefined,
    issueDate: formData.get("issueDate"),
    currencyCode: formData.get("currencyCode") ?? "EUR",
    usesInclusiveTax: formData.get("usesInclusiveTax") === "true",
    contactName: formData.get("contactName"),
    contactEmail: formData.get("contactEmail") ?? "",
    contactVatNumber: formData.get("contactVatNumber") ?? "",
    contactAddress: formData.get("contactAddress") ?? "",
    reason: formData.get("reason"),
    reasonNote: formData.get("reasonNote") ?? "",
    notes: formData.get("notes") ?? "",
    terms: formData.get("terms") ?? "",
    items: rawItems,
  });
  if (!parsed.success) {
    return { success: false, error: parsed.error.flatten().fieldErrors };
  }

  const data = parsed.data;

  // Validate contactId + the optional invoiceId + every line-item
  // productId belong to the session org BEFORE the UPDATE. Mirror of
  // the createCreditNote guard.
  try {
    await assertContactInOrg(db, data.contactId, orgId);
    if (data.invoiceId) {
      await assertInvoiceInOrg(db, data.invoiceId, orgId);
    }
    const productIds = data.items
      .map((i) => i.productId)
      .filter((id): id is string => !!id);
    await assertProductsInOrg(db, productIds, orgId);
  } catch (err) {
    if (err instanceof Error && err.message === CROSS_ORG_ACCESS_ERROR) {
      return {
        success: false,
        error: { _: ["Referenced contact, invoice or product not found"] },
      };
    }
    throw err;
  }
  if (data.invoiceId && (await isExternalParent(orgId, data.invoiceId))) {
    return { success: false, error: { _: [EXTERNAL_INVOICE_CODE] } };
  }

  const totals = calculateInvoiceTotals(
    data.items.map((i) => ({
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      taxRate: i.taxRate,
    })),
    data.usesInclusiveTax,
  );
  if (data.invoiceId) {
    const check = await checkCreditAgainstInvoice(db, {
      orgId,
      invoiceId: data.invoiceId,
      contactId: data.contactId,
      currencyCode: data.currencyCode,
      newTotal: totals.total,
      excludeCreditNoteId: id,
    });
    if (!check.ok) return creditRefusal(check);
  }

  // Refresh the FX snapshot only when currency or issue date changed
  // since the previous version. Otherwise keep the original rate so
  // historical reports stay deterministic for unrelated edits.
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

  // Wrap header update + delete-then-reinsert items in one
  // transaction so a mid-loop failure cannot leave the credit note
  // with the old items deleted and only a prefix of the new items
  // inserted. The edit path is more dangerous than create — the
  // deletion comes BEFORE the inserts.
  const saved = await db.transaction(async (tx) => {
    // Only a draft may be overwritten: a note another tab just published
    // matches no row here.
    const updated = await tx
      .update(creditNotes)
      .set({
        contactId: data.contactId,
        invoiceId: data.invoiceId || null,
        issueDate: data.issueDate,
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
        reason: data.reason,
        reasonNote: data.reasonNote || null,
        notes: data.notes || null,
        terms: data.terms || null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(creditNotes.id, id),
          eq(creditNotes.orgId, orgId),
          eq(creditNotes.status, CREDIT_NOTE_STATUS.DRAFT),
        ),
      )
      .returning({ id: creditNotes.id });
    if (updated.length === 0) return false;

    // creditNoteItems has no orgId column. The L195 pre-check
    // verified orgId, so creditNoteId is session-verified; scope flows
    // through the parent.
    await tx
      .delete(creditNoteItems)
      .where(eq(creditNoteItems.creditNoteId, id));
    for (const item of data.items) {
      const lineTotals = calculateLineTotal({
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        taxRate: item.taxRate,
        usesInclusiveTax: data.usesInclusiveTax,
      });
      await tx.insert(creditNoteItems).values({
        creditNoteId: id,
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
    return true;
  });
  if (!saved) {
    return creditRefusal({ code: CREDIT_CHECK_CODE.CHANGED });
  }

  revalidatePath("/credit-notes");
  revalidatePath(`/credit-notes/${id}`);
  return { success: true };
}

export async function publishCreditNote(id: string) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  const orgId = session.org.id;
  const [cn] = await db
    .select()
    .from(creditNotes)
    .where(and(eq(creditNotes.id, id), eq(creditNotes.orgId, orgId)));
  if (!cn) return { success: false, error: "Credit note not found" };
  if (isExternalCreditNote(cn)) return EXTERNAL_CREDIT_NOTE_REFUSAL;
  if (cn.status !== CREDIT_NOTE_STATUS.DRAFT) {
    return {
      success: false,
      error: "Only draft credit notes can be published",
    };
  }

  const refused = await db.transaction(async (tx) => {
    const check = await lockCreditNoteForTransition(tx, {
      orgId,
      creditNoteId: id,
      invoiceId: cn.invoiceId,
      fromStatuses: [CREDIT_NOTE_STATUS.DRAFT],
    });
    if (!check.ok) return check;
    await tx
      .update(creditNotes)
      .set({
        status: CREDIT_NOTE_STATUS.PUBLISHED,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(creditNotes.id, id),
          eq(creditNotes.orgId, orgId),
          eq(creditNotes.status, CREDIT_NOTE_STATUS.DRAFT),
        ),
      );
    await assignCreditNoteNumberIfMissing(id, orgId, tx);
    return null;
  });
  if (refused) {
    return {
      success: false,
      error: refused.code,
      remaining: refused.remaining,
    };
  }

  await recordActivity({
    orgId,
    entityType: ENTITY_TYPE.CREDIT_NOTE,
    entityId: id,
    userId: session.user.id,
    type: ACTIVITY_TYPE.CREDIT_NOTE_PUBLISHED,
    payload: {
      from: CREDIT_NOTE_STATUS.DRAFT,
      to: CREDIT_NOTE_STATUS.PUBLISHED,
    },
  });

  revalidatePath("/credit-notes");
  revalidatePath(`/credit-notes/${id}`);
  return { success: true };
}

export async function sendCreditNote(id: string) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  const orgId = session.org.id;
  const [cn] = await db
    .select()
    .from(creditNotes)
    .where(and(eq(creditNotes.id, id), eq(creditNotes.orgId, orgId)));
  if (!cn) return { success: false, error: "Credit note not found" };
  if (isExternalCreditNote(cn)) return EXTERNAL_CREDIT_NOTE_REFUSAL;
  if (
    cn.status !== CREDIT_NOTE_STATUS.DRAFT &&
    cn.status !== CREDIT_NOTE_STATUS.PUBLISHED
  ) {
    return {
      success: false,
      error: "Only draft or published credit notes can be sent",
    };
  }

  const refused = await db.transaction(async (tx) => {
    const check = await lockCreditNoteForTransition(tx, {
      orgId,
      creditNoteId: id,
      invoiceId: cn.invoiceId,
      fromStatuses: [CREDIT_NOTE_STATUS.DRAFT, CREDIT_NOTE_STATUS.PUBLISHED],
    });
    if (!check.ok) return check;
    await tx
      .update(creditNotes)
      .set({
        status: CREDIT_NOTE_STATUS.SENT,
        sentAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(creditNotes.id, id),
          eq(creditNotes.orgId, orgId),
          inArray(creditNotes.status, [
            CREDIT_NOTE_STATUS.DRAFT,
            CREDIT_NOTE_STATUS.PUBLISHED,
          ]),
        ),
      );
    await assignCreditNoteNumberIfMissing(id, orgId, tx);
    return null;
  });
  // A refused send never reaches the tax-system submission below.
  if (refused) {
    return {
      success: false,
      error: refused.code,
      remaining: refused.remaining,
    };
  }

  await recordActivity({
    orgId,
    entityType: ENTITY_TYPE.CREDIT_NOTE,
    entityId: id,
    userId: session.user.id,
    type: ACTIVITY_TYPE.CREDIT_NOTE_SENT,
    payload: {
      from: cn.status,
      to: CREDIT_NOTE_STATUS.SENT,
      recipientEmail: cn.contactEmail ?? null,
    },
  });

  await submitCreditNoteThroughPlugins(
    id,
    {
      id: orgId,
      taxId: session.org.taxId ?? null,
      countryCode: session.org.countryCode ?? null,
    },
    session.user.id,
  );

  revalidatePath("/credit-notes");
  revalidatePath(`/credit-notes/${id}`);
  return { success: true };
}

export async function cancelCreditNote(id: string) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  const orgId = session.org.id;
  const [cn] = await db
    .select()
    .from(creditNotes)
    .where(and(eq(creditNotes.id, id), eq(creditNotes.orgId, orgId)));
  if (!cn) return { success: false, error: "Credit note not found" };
  if (isExternalCreditNote(cn)) return EXTERNAL_CREDIT_NOTE_REFUSAL;
  if (cn.status === CREDIT_NOTE_STATUS.CANCELLED) {
    return { success: false, error: "Already cancelled" };
  }

  await db
    .update(creditNotes)
    .set({ status: CREDIT_NOTE_STATUS.CANCELLED, updatedAt: new Date() })
    .where(and(eq(creditNotes.id, id), eq(creditNotes.orgId, orgId)));

  await recordActivity({
    orgId,
    entityType: ENTITY_TYPE.CREDIT_NOTE,
    entityId: id,
    userId: session.user.id,
    type: ACTIVITY_TYPE.CREDIT_NOTE_CANCELLED,
    payload: { from: cn.status, to: CREDIT_NOTE_STATUS.CANCELLED },
  });

  revalidatePath("/credit-notes");
  revalidatePath(`/credit-notes/${id}`);
  return { success: true };
}

export async function deleteCreditNote(id: string) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  const orgId = session.org.id;
  const [cn] = await db
    .select()
    .from(creditNotes)
    .where(and(eq(creditNotes.id, id), eq(creditNotes.orgId, orgId)));
  if (!cn) return { success: false, error: "Credit note not found" };
  if (isExternalCreditNote(cn)) return EXTERNAL_CREDIT_NOTE_REFUSAL;
  if (cn.status !== CREDIT_NOTE_STATUS.DRAFT) {
    return {
      success: false,
      error: "Only draft credit notes can be deleted",
    };
  }

  // Tombstone activity outside the delete transaction, best-effort.
  await deleteCreditNoteRow(orgId, id);

  await recordActivity({
    orgId,
    entityType: ENTITY_TYPE.CREDIT_NOTE,
    entityId: id,
    userId: session.user.id,
    type: ACTIVITY_TYPE.CREDIT_NOTE_DELETED,
    payload: { status: cn.status },
  });

  revalidatePath("/credit-notes");
  return { success: true };
}
