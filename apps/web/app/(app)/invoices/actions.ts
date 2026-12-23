"use server";

import { revalidatePath } from "next/cache";
import { authorize, FORBIDDEN, authorizeSession } from "@/lib/permissions";
import {
  invoices,
  invoiceItems,
  INVOICE_STATUS,
  createInvoiceSchema,
  updateInvoiceSchema,
  ACTIVITY_TYPE,
  ENTITY_TYPE,
  activities,
} from "@/lib/entities";
import {
  submitInvoiceThroughPlugins,
  cancelInvoiceOnPlugins,
} from "@/lib/country/submit-invoice";
import {
  DIRECT_SUBMISSION_DISABLED_CODE,
  INVOICE_SAVE_FAILED_CODE,
  RATE_UNAVAILABLE_CODE,
} from "@/lib/config";
import { eq, and } from "drizzle-orm";
import { db } from "@/lib/db";
import { calculateInvoiceTotals } from "@/lib/invoicing/calculations";
import {
  CONTACT_NOT_FOUND,
  draftExchangeRate,
  parseDraftInvoice,
  saveDraftInvoice,
} from "@/lib/invoicing/draft-invoices";
import { insertInvoiceLines } from "@/lib/invoicing/invoice-lines";
import { inOrg } from "@/lib/tenancy";
import {
  EXTERNAL_INVOICE_CODE,
  isExternalInvoice,
  paidActivityPayload,
  paidColumns,
} from "@/lib/invoicing";
import { assignDocumentNumber } from "@/lib/invoicing";
import { markSourceRecordsDeleted } from "@/lib/documents";
import { getFxRateWithFallback } from "@/lib/fx";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import { createLogger, describeError } from "@/lib/logging";
import { recordActivity, recordActivityInTx } from "@/lib/activities/record";
import {
  assertContactInOrg,
  assertProductsInOrg,
  CROSS_ORG_ACCESS_ERROR,
} from "@/lib/security";

const log = createLogger("invoices");

/** The lookup calls the rate provider; a failure is a message, not a crash. */
async function lookUpRate(
  orgId: string,
  ...args: Parameters<typeof draftExchangeRate>
) {
  try {
    return { rate: await draftExchangeRate(...args) };
  } catch (err) {
    log.error("exchange rate lookup failed", {
      orgId,
      error: describeError(err),
    });
    return { rate: null };
  }
}

const NOT_FOUND_MESSAGE = "Referenced contact or product not found";

/** Logs the failed save and returns the code the UI shows as a message. */
function saveFailed(err: unknown, ids: { orgId: string; invoiceId?: string }) {
  log.error("invoice save failed", {
    ...ids,
    error: describeError(err),
  });
  return INVOICE_SAVE_FAILED_CODE;
}

export async function createInvoice(formData: FormData) {
  const session = await authorizeSession("books.write");
  if (!session) return { success: false as const, error: FORBIDDEN };

  const orgId = session.org.id;
  log.info("invoice creation started", { orgId });

  let rawItems: unknown;
  try {
    rawItems = JSON.parse((formData.get("items") as string) ?? "[]");
  } catch {
    log.warn("invalid line items JSON", { orgId });
    return { success: false, error: { items: ["Invalid line items data"] } };
  }

  const parsed = createInvoiceSchema.safeParse({
    contactId: formData.get("contactId"),
    issueDate: formData.get("issueDate"),
    dueDate: formData.get("dueDate") || undefined,
    currencyCode: formData.get("currencyCode") ?? "EUR",
    usesInclusiveTax: formData.get("usesInclusiveTax") === "true",
    contactName: formData.get("contactName"),
    contactEmail: formData.get("contactEmail") ?? "",
    contactVatNumber: formData.get("contactVatNumber") ?? "",
    contactAddress: formData.get("contactAddress") ?? "",
    notes: formData.get("notes") ?? "",
    terms: formData.get("terms") ?? "",
    internalNotes: formData.get("internalNotes") ?? "",
    items: rawItems,
  });

  if (!parsed.success) {
    log.warn("invoice validation failed", { orgId });
    return { success: false, error: parsed.error.flatten().fieldErrors };
  }

  // The invoice, its lines, the number and the activity entries are one
  // transaction: a failure keeps none of them, and the number stays free.
  const publish = formData.get("publish") === "true";
  const draft = parseDraftInvoice(parsed.data);
  const looked = await lookUpRate(
    orgId,
    draft.currencyCode,
    session.org.defaultCurrency,
    draft.issueDate,
  );
  if (looked.rate === null) {
    return { success: false, error: { _: [RATE_UNAVAILABLE_CODE] } };
  }
  const exchangeRate = looked.rate;
  let result;
  try {
    result = await inOrg({ orgId, userId: session.user.id }, async (tx) => {
      const { invoice } = await saveDraftInvoice(
        tx,
        orgId,
        draft,
        exchangeRate,
      );
      const actor = {
        orgId,
        entityType: ENTITY_TYPE.INVOICE,
        entityId: invoice.id,
        userId: session.user.id,
      };
      await recordActivityInTx(tx, {
        ...actor,
        type: ACTIVITY_TYPE.INVOICE_CREATED,
        payload: {
          status: publish ? INVOICE_STATUS.PUBLISHED : INVOICE_STATUS.DRAFT,
          total: invoice.total,
          currency: invoice.currencyCode,
        },
      });
      if (!publish) return { invoice, assignedNumber: null };
      await tx
        .update(invoices)
        .set({ status: INVOICE_STATUS.PUBLISHED, updatedAt: new Date() })
        .where(and(eq(invoices.id, invoice.id), eq(invoices.orgId, orgId)));
      const number = await assignDocumentNumber(
        "invoice",
        invoice.id,
        orgId,
        tx,
      );
      await recordActivityInTx(tx, {
        ...actor,
        type: ACTIVITY_TYPE.INVOICE_PUBLISHED,
        payload: { from: INVOICE_STATUS.DRAFT, to: INVOICE_STATUS.PUBLISHED },
      });
      return { invoice, assignedNumber: number };
    });
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message === CROSS_ORG_ACCESS_ERROR ||
        err.message === CONTACT_NOT_FOUND)
    ) {
      return { success: false, error: { _: [NOT_FOUND_MESSAGE] } };
    }
    return {
      success: false,
      error: { _: [saveFailed(err, { orgId })] },
    };
  }
  const { invoice, assignedNumber } = result;

  log.info("invoice created", {
    orgId,
    invoiceId: invoice.id,
    published: publish,
    itemCount: parsed.data.items.length,
  });

  revalidatePath("/invoices");
  return {
    success: true,
    invoice: {
      ...invoice,
      invoiceNumber: assignedNumber ?? invoice.invoiceNumber,
    },
  };
}

export async function updateInvoice(id: string, formData: FormData) {
  const session = await authorizeSession("books.write");
  if (!session) return { success: false as const, error: FORBIDDEN };

  const orgId = session.org.id;
  log.info("invoice update started", { orgId, invoiceId: id });

  const [existing] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, id), eq(invoices.orgId, session.org.id)));

  if (!existing) {
    log.warn("invoice not found for update", { orgId, invoiceId: id });
    return { success: false, error: { _: ["Invoice not found"] } };
  }
  if (isExternalInvoice(existing)) {
    return { success: false, error: { _: [EXTERNAL_INVOICE_CODE] } };
  }
  if (existing.status !== INVOICE_STATUS.DRAFT) {
    log.warn("attempted update on non-draft invoice", {
      orgId,
      invoiceId: id,
      status: existing.status,
    });
    return {
      success: false,
      error: { _: ["Only draft invoices can be edited"] },
    };
  }

  let rawItems: unknown;
  try {
    rawItems = JSON.parse((formData.get("items") as string) ?? "[]");
  } catch {
    log.warn("invalid line items JSON", { orgId, invoiceId: id });
    return { success: false, error: { items: ["Invalid line items data"] } };
  }

  const parsed = updateInvoiceSchema.safeParse({
    contactId: formData.get("contactId"),
    issueDate: formData.get("issueDate"),
    dueDate: formData.get("dueDate") || undefined,
    currencyCode: formData.get("currencyCode") ?? "EUR",
    usesInclusiveTax: formData.get("usesInclusiveTax") === "true",
    contactName: formData.get("contactName"),
    contactEmail: formData.get("contactEmail") ?? "",
    contactVatNumber: formData.get("contactVatNumber") ?? "",
    contactAddress: formData.get("contactAddress") ?? "",
    notes: formData.get("notes") ?? "",
    terms: formData.get("terms") ?? "",
    internalNotes: formData.get("internalNotes") ?? "",
    items: rawItems,
  });

  if (!parsed.success) {
    return { success: false, error: parsed.error.flatten().fieldErrors };
  }

  const data = parsed.data;
  const usesInclusiveTax = data.usesInclusiveTax;

  const totals = calculateInvoiceTotals(
    data.items.map((i) => ({
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      taxRate: i.taxRate,
    })),
    usesInclusiveTax,
  );

  // Refresh the FX snapshot only when currency or issue date changed; other
  // edits keep the original rate so historical reports stay deterministic.
  // The lookup calls the rate provider, so it runs before the scope opens.
  const changedFrom = (row: { currencyCode: string; issueDate: string }) =>
    data.currencyCode !== row.currencyCode || data.issueDate !== row.issueDate;
  let nextExchangeRate: string | null = null;
  if (changedFrom(existing)) {
    const looked = await lookUpRate(
      orgId,
      data.currencyCode,
      session.org.defaultCurrency,
      data.issueDate,
      existing.exchangeRate,
    );
    if (looked.rate === null) {
      return { success: false, error: { _: [RATE_UNAVAILABLE_CODE] } };
    }
    nextExchangeRate = looked.rate;
  }

  // One transaction: the header, the lines and the activity entry are kept
  // together or not at all. The row lock also makes two edits at the same
  // moment run one after the other, so the result is never a mix of both.
  let outcome;
  try {
    outcome = await inOrg({ orgId, userId: session.user.id }, async (tx) => {
      const [locked] = await tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.id, id), eq(invoices.orgId, orgId)))
        .for("update");
      if (locked?.status !== INVOICE_STATUS.DRAFT) return "not_draft" as const;

      // Zod accepts any UUID; verify contactId and productIds against orgId
      // first, or a cross-org productId silently links to another org's
      // product.
      try {
        await assertContactInOrg(tx, data.contactId, orgId);
        const productIds = data.items
          .map((i) => i.productId)
          .filter((id): id is string => !!id);
        await assertProductsInOrg(tx, productIds, orgId);
      } catch (err) {
        if (err instanceof Error && err.message === CROSS_ORG_ACCESS_ERROR) {
          return "cross_org" as const;
        }
        throw err;
      }

      // Another edit changed the currency or date since the rate was looked
      // up: save nothing, the user retries on the new state.
      const exchangeRate = changedFrom(locked)
        ? nextExchangeRate
        : locked.exchangeRate;
      if (exchangeRate === null) return "stale_rate" as const;

      await tx
        .update(invoices)
        .set({
          contactId: data.contactId,
          issueDate: data.issueDate,
          dueDate: data.dueDate || null,
          currencyCode: data.currencyCode,
          exchangeRate,
          usesInclusiveTax,
          subtotal: totals.subtotal,
          taxAmount: totals.taxAmount,
          total: totals.total,
          balance: totals.total,
          contactName: data.contactName,
          contactEmail: data.contactEmail || null,
          contactVatNumber: data.contactVatNumber || null,
          contactAddress: data.contactAddress || null,
          notes: data.notes || null,
          terms: data.terms || null,
          internalNotes: data.internalNotes || null,
          updatedAt: new Date(),
        })
        .where(and(eq(invoices.id, id), eq(invoices.orgId, orgId)));

      // invoice_item has no orgId column; scope flows through the parent,
      // locked and verified above.
      await tx.delete(invoiceItems).where(eq(invoiceItems.invoiceId, id));
      await insertInvoiceLines(tx, id, data.items, usesInclusiveTax);

      await recordActivityInTx(tx, {
        orgId,
        entityType: ENTITY_TYPE.INVOICE,
        entityId: id,
        userId: session.user.id,
        type: ACTIVITY_TYPE.INVOICE_UPDATED,
        payload: { itemCount: data.items.length, total: totals.total },
      });
      return "saved" as const;
    });
  } catch (err) {
    return {
      success: false,
      error: { _: [saveFailed(err, { orgId, invoiceId: id })] },
    };
  }

  if (outcome === "not_draft") {
    return {
      success: false,
      error: { _: ["Only draft invoices can be edited"] },
    };
  }
  if (outcome === "cross_org") {
    return { success: false, error: { _: [NOT_FOUND_MESSAGE] } };
  }
  if (outcome === "stale_rate") {
    return {
      success: false,
      error: { _: ["The invoice changed during the edit. Try again."] },
    };
  }

  log.info("invoice updated", {
    orgId,
    invoiceId: id,
    itemCount: data.items.length,
  });

  revalidatePath("/invoices");
  revalidatePath(`/invoices/${id}`);
  return { success: true };
}

export async function sendInvoice(id: string) {
  const session = await authorizeSession("books.write");
  if (!session) return { success: false as const, error: FORBIDDEN };

  const orgId = session.org.id;
  log.info("invoice send started", { orgId, invoiceId: id });

  const [invoice] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, id), eq(invoices.orgId, session.org.id)));

  if (!invoice) {
    log.warn("invoice not found for send", { orgId, invoiceId: id });
    return { success: false, error: "Invoice not found" };
  }
  if (isExternalInvoice(invoice)) {
    return { success: false, error: EXTERNAL_INVOICE_CODE };
  }
  if (
    invoice.status !== INVOICE_STATUS.DRAFT &&
    invoice.status !== INVOICE_STATUS.PUBLISHED
  ) {
    log.warn("attempted send on invalid status", {
      orgId,
      invoiceId: id,
      status: invoice.status,
    });
    return {
      success: false,
      error: "Only draft or published invoices can be sent",
    };
  }

  // One transaction keeps the SENT flip and number assignment atomic. The
  // helper is idempotent: no-op when the number is already set.
  await db.transaction(async (tx) => {
    await tx
      .update(invoices)
      .set({
        status: INVOICE_STATUS.SENT,
        sentAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(invoices.id, id), eq(invoices.orgId, orgId)));
    await assignDocumentNumber("invoice", id, orgId, tx);
  });

  // Submit through the country plugin integrations (non-blocking)
  const submissionResults = await submitInvoiceThroughPlugins(
    id,
    {
      id: session.org.id,
      taxId: session.org.taxId,
      countryCode: session.org.countryCode,
    },
    session.user.id,
  );
  for (const r of submissionResults) {
    if (r.errorCode === DIRECT_SUBMISSION_DISABLED_CODE) continue;
    if (!r.ok) {
      log.error("integration submission failed", {
        orgId,
        invoiceId: id,
        kind: r.kind,
        error: r.error ?? "unknown",
      });
    } else {
      log.info("integration submission ok", {
        orgId,
        invoiceId: id,
        kind: r.kind,
        externalId: r.externalId,
      });
    }
  }

  log.info("invoice sent", { orgId, invoiceId: id });

  await recordActivity({
    orgId,
    entityType: ENTITY_TYPE.INVOICE,
    entityId: id,
    userId: session.user.id,
    type: ACTIVITY_TYPE.INVOICE_SENT,
    payload: {
      from: invoice.status,
      to: INVOICE_STATUS.SENT,
      recipientEmail: invoice.contactEmail ?? null,
    },
  });

  revalidatePath("/invoices");
  revalidatePath(`/invoices/${id}`);
  return { success: true };
}

export async function publishInvoice(id: string) {
  const principal = await authorize("books.write");
  if (!principal) return { success: false as const, error: FORBIDDEN };

  const orgId = principal.orgId;

  // One transaction keeps the status flip, the number and the activity entry
  // together: a failure leaves the draft as it was and the number free.
  let outcome;
  try {
    outcome = await inOrg({ orgId, userId: principal.userId }, async (tx) => {
      const [invoice] = await tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.id, id), eq(invoices.orgId, orgId)))
        .for("update");
      if (!invoice) return { kind: "missing" as const };
      if (isExternalInvoice(invoice)) return { kind: "external" as const };
      if (invoice.status !== INVOICE_STATUS.DRAFT) {
        return { kind: "not_draft" as const, status: invoice.status };
      }
      await tx
        .update(invoices)
        .set({ status: INVOICE_STATUS.PUBLISHED, updatedAt: new Date() })
        .where(and(eq(invoices.id, id), eq(invoices.orgId, orgId)));
      await assignDocumentNumber("invoice", id, orgId, tx);
      await recordActivityInTx(tx, {
        orgId,
        entityType: ENTITY_TYPE.INVOICE,
        entityId: id,
        userId: principal.userId,
        type: ACTIVITY_TYPE.INVOICE_PUBLISHED,
        payload: { from: INVOICE_STATUS.DRAFT, to: INVOICE_STATUS.PUBLISHED },
      });
      return { kind: "published" as const };
    });
  } catch (err) {
    return {
      success: false,
      error: saveFailed(err, { orgId, invoiceId: id }),
    };
  }

  if (outcome.kind === "missing") {
    log.warn("invoice not found for publish", { orgId, invoiceId: id });
    return { success: false, error: "Invoice not found" };
  }
  if (outcome.kind === "external") {
    return { success: false, error: EXTERNAL_INVOICE_CODE };
  }
  if (outcome.kind === "not_draft") {
    log.warn("attempted publish on non-draft invoice", {
      orgId,
      invoiceId: id,
      status: outcome.status,
    });
    return { success: false, error: "Only draft invoices can be published" };
  }

  log.info("invoice published", { orgId, invoiceId: id });

  revalidatePath("/invoices");
  revalidatePath(`/invoices/${id}`);
  return { success: true };
}

export async function markAsPaid(id: string) {
  const principal = await authorize("books.write");
  if (!principal) return { success: false as const, error: FORBIDDEN };

  const orgId = principal.orgId;

  const [invoice] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, id), eq(invoices.orgId, principal.orgId)));

  if (!invoice) {
    log.warn("invoice not found for mark-as-paid", { orgId, invoiceId: id });
    return { success: false, error: "Invoice not found" };
  }
  if (
    invoice.status !== INVOICE_STATUS.SENT &&
    invoice.status !== INVOICE_STATUS.PUBLISHED
  ) {
    log.warn("attempted mark-as-paid on invalid status", {
      orgId,
      invoiceId: id,
      status: invoice.status,
    });
    return {
      success: false,
      error: "Only published or sent invoices can be marked as paid.",
    };
  }

  await db
    .update(invoices)
    .set(paidColumns(new Date()))
    .where(and(eq(invoices.id, id), eq(invoices.orgId, orgId)));

  log.info("invoice marked as paid", { orgId, invoiceId: id });

  await recordActivity({
    orgId,
    entityType: ENTITY_TYPE.INVOICE,
    entityId: id,
    userId: principal.userId,
    type: ACTIVITY_TYPE.INVOICE_PAID,
    payload: paidActivityPayload(invoice),
  });

  revalidatePath("/invoices");
  revalidatePath(`/invoices/${id}`);
  return { success: true };
}

export async function cancelInvoice(id: string) {
  const session = await authorizeSession("books.write");
  if (!session) return { success: false as const, error: FORBIDDEN };

  const orgId = session.org.id;

  const [invoice] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, id), eq(invoices.orgId, session.org.id)));

  if (!invoice) {
    log.warn("invoice not found for cancel", { orgId, invoiceId: id });
    return { success: false, error: "Invoice not found" };
  }
  if (isExternalInvoice(invoice)) {
    return { success: false, error: EXTERNAL_INVOICE_CODE };
  }
  if (invoice.status === INVOICE_STATUS.PAID) {
    log.warn("attempted cancel on paid invoice", { orgId, invoiceId: id });
    return { success: false, error: "Paid invoices cannot be cancelled" };
  }

  await db
    .update(invoices)
    .set({
      status: INVOICE_STATUS.CANCELLED,
      updatedAt: new Date(),
    })
    .where(and(eq(invoices.id, id), eq(invoices.orgId, orgId)));

  const cancellations = await cancelInvoiceOnPlugins(id, {
    id: session.org.id,
    taxId: session.org.taxId,
    countryCode: session.org.countryCode,
  });
  for (const r of cancellations) {
    if (r.errorCode === DIRECT_SUBMISSION_DISABLED_CODE) continue;
    if (!r.ok) {
      log.error("integration cancellation failed", {
        orgId,
        invoiceId: id,
        kind: r.kind,
        error: r.error ?? "unknown",
      });
    }
  }

  log.info("invoice cancelled", { orgId, invoiceId: id });

  await recordActivity({
    orgId,
    entityType: ENTITY_TYPE.INVOICE,
    entityId: id,
    userId: session.user.id,
    type: ACTIVITY_TYPE.INVOICE_CANCELLED,
    payload: { from: invoice.status, to: INVOICE_STATUS.CANCELLED },
  });

  revalidatePath("/invoices");
  revalidatePath(`/invoices/${id}`);
  return { success: true };
}

export async function deleteInvoice(id: string) {
  const principal = await authorize("books.write");
  if (!principal) return { success: false as const, error: FORBIDDEN };

  const orgId = principal.orgId;

  const [invoice] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, id), eq(invoices.orgId, principal.orgId)));

  if (!invoice) {
    log.warn("invoice not found for delete", { orgId, invoiceId: id });
    return { success: false, error: "Invoice not found" };
  }
  if (isExternalInvoice(invoice)) {
    return { success: false, error: EXTERNAL_INVOICE_CODE };
  }
  if (invoice.status !== INVOICE_STATUS.DRAFT) {
    log.warn("attempted delete on non-draft invoice", {
      orgId,
      invoiceId: id,
      status: invoice.status,
    });
    return { success: false, error: "Only draft invoices can be deleted" };
  }

  // Both deletes share one transaction, so a failed invoice delete cannot leave
  // the invoice live with its audit history gone. The tombstone recordActivity
  // below stays best-effort, outside it.
  const deleted = await db.transaction(async (tx) => {
    // Lock the invoice, then the source rows linked to it: the order of a link.
    // The status is checked again under the lock.
    const [locked] = await tx
      .select({ status: invoices.status })
      .from(invoices)
      .where(and(eq(invoices.id, id), eq(invoices.orgId, orgId)))
      .for("update");
    if (locked?.status !== INVOICE_STATUS.DRAFT) return false;
    await markSourceRecordsDeleted(tx, orgId, { invoiceId: id });
    await tx
      .delete(activities)
      .where(
        and(
          eq(activities.entityType, ENTITY_TYPE.INVOICE),
          eq(activities.entityId, id),
        ),
      );
    await tx
      .delete(invoices)
      .where(and(eq(invoices.id, id), eq(invoices.orgId, principal.orgId)));
    return true;
  });
  if (!deleted) {
    return { success: false, error: "Only draft invoices can be deleted" };
  }

  log.info("invoice deleted", { orgId, invoiceId: id });

  // Recorded after the row is gone, so the next per-invoiceId activity delete
  // orphans it; acceptable for a deleted draft.
  await recordActivity({
    orgId,
    entityType: ENTITY_TYPE.INVOICE,
    entityId: id,
    userId: principal.userId,
    type: ACTIVITY_TYPE.INVOICE_DELETED,
    payload: { status: invoice.status },
  });

  revalidatePath("/invoices");
  return { success: true };
}
